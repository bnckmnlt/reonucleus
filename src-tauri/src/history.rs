use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;

const MAX_HISTORY_ITEMS: usize = 2000;

fn parse_history_line(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    // zsh extended history format: ": 1700000000:0;command"
    let cmd = if let Some(rest) = trimmed.strip_prefix(": ") {
        if let Some((_, after_semi)) = rest.split_once(';') {
            after_semi.trim()
        } else {
            trimmed
        }
    } else {
        trimmed
    };
    if cmd.is_empty() {
        None
    } else {
        Some(cmd.to_string())
    }
}

fn collect_unique_newest_first(contents: &[String], limit: usize) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for content in contents {
        for line in content.lines().rev() {
            if out.len() >= limit {
                return out;
            }
            if let Some(cmd) = parse_history_line(line) {
                if seen.insert(cmd.clone()) {
                    out.push(cmd);
                }
            }
        }
    }
    out
}

fn history_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    #[cfg(unix)]
    if let Some(home) = dirs::home_dir() {
        paths.push(home.join(".zsh_history"));
        paths.push(home.join(".bash_history"));
    }
    #[cfg(windows)]
    if let Some(roaming) = dirs::data_dir() {
        paths.push(
            roaming
                .join("Microsoft")
                .join("Windows")
                .join("PowerShell")
                .join("PSReadLine")
                .join("ConsoleHost_history.txt"),
        );
    }
    paths
}

#[tauri::command]
pub fn load_history() -> Vec<String> {
    let mut contents = Vec::new();
    for path in history_paths() {
        if let Ok(bytes) = fs::read(path) {
            contents.push(String::from_utf8_lossy(&bytes).into_owned());
        }
    }
    collect_unique_newest_first(&contents, MAX_HISTORY_ITEMS)
}

#[tauri::command]
pub fn load_zoxide_dirs() -> Vec<String> {
    let output = std::process::Command::new("zoxide")
        .args(["query", "-l"])
        .output();
    match output {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .take(500)
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    }
}

#[tauri::command]
pub fn list_files() -> Vec<String> {
    let root = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let mut results = Vec::new();
    let mut stack = vec![(root.clone(), 0usize)];
    let skip = [
        ".git",
        "node_modules",
        "target",
        ".cache",
        ".local",
        ".cargo",
        ".rustup",
        ".npm",
        "dist",
    ];
    while let Some((dir, depth)) = stack.pop() {
        if results.len() >= 1500 || depth > 4 {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if skip.contains(&name_str.as_ref()) || (depth == 0 && name_str.starts_with('.')) {
                continue;
            }
            if path.is_dir() {
                stack.push((path, depth + 1));
            } else if let Ok(rel) = path.strip_prefix(&root) {
                results.push(format!("~/{}", rel.to_string_lossy()));
                if results.len() >= 1500 {
                    break;
                }
            }
        }
    }
    results
}

#[tauri::command]
pub fn list_dirs() -> Vec<String> {
    let root = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let mut results = Vec::new();
    let mut stack = vec![(root.clone(), 0usize)];
    let skip = [
        ".git",
        "node_modules",
        "target",
        ".cache",
        ".local",
        ".cargo",
        ".rustup",
        ".npm",
        "dist",
    ];
    while let Some((dir, depth)) = stack.pop() {
        if results.len() >= 1500 || depth > 4 {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if skip.contains(&name_str.as_ref()) || (depth == 0 && name_str.starts_with('.')) {
                continue;
            }
            if let Ok(rel) = path.strip_prefix(&root) {
                results.push(format!("~/{}", rel.to_string_lossy()));
                if results.len() >= 1500 {
                    break;
                }
            }
            stack.push((path, depth + 1));
        }
    }
    results.sort();
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_zsh_and_deduplicates_newest_first() {
        let sample = vec![
            ": 1700000001:0;git status\n: 1700000002:0;cargo test\n: 1700000003:0;git status\n"
                .to_string(),
        ];
        assert_eq!(
            collect_unique_newest_first(&sample, 10),
            vec!["git status".to_string(), "cargo test".to_string()]
        );
    }
}
