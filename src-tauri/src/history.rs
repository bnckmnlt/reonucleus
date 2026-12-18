use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

const MAX_HISTORY_ITEMS: usize = 2000;
const MAX_HISTORY_BYTES: u64 = 2 * 1024 * 1024;
const SKIP_WALK_NAMES: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".cache",
    ".local",
    ".cargo",
    ".rustup",
    ".npm",
    "dist",
    "AppData",
    "Library",
    "Application Data",
    "Local Settings",
    "$Recycle.Bin",
    "System Volume Information",
];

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

fn read_tail_bytes(path: &Path, max_bytes: u64) -> std::io::Result<Vec<u8>> {
    let mut file = fs::File::open(path)?;
    let len = file.metadata()?.len();
    if len > max_bytes {
        file.seek(SeekFrom::End(-(max_bytes as i64)))?;
    }
    let mut buf = Vec::with_capacity(len.min(max_bytes) as usize);
    file.read_to_end(&mut buf)?;
    Ok(buf)
}

#[tauri::command]
pub async fn load_history() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut contents = Vec::new();
        for path in history_paths() {
            if let Ok(bytes) = read_tail_bytes(&path, MAX_HISTORY_BYTES) {
                contents.push(String::from_utf8_lossy(&bytes).into_owned());
            }
        }
        collect_unique_newest_first(&contents, MAX_HISTORY_ITEMS)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn load_zoxide_dirs() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let Some(zoxide_bin) = crate::tools::resolve_tool_binary("zoxide") else {
            return Vec::new();
        };
        let mut cmd = std::process::Command::new(zoxide_bin);
        cmd.args(["query", "-l"]);
        match crate::proc_util::run_with_timeout(cmd, Duration::from_millis(2500), 512 * 1024) {
            Ok(out) if out.success => String::from_utf8_lossy(&out.stdout)
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .take(500)
                .map(str::to_string)
                .collect(),
            _ => Vec::new(),
        }
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn list_files() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let root = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let mut results = Vec::new();
        let mut stack = vec![(root, 0usize)];
        while let Some((dir, depth)) = stack.pop() {
            if results.len() >= 1500 || depth > 4 {
                continue;
            }
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if SKIP_WALK_NAMES.contains(&name_str.as_ref())
                    || (depth == 0 && name_str.starts_with('.'))
                {
                    continue;
                }
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                let path = entry.path();
                if ft.is_dir() {
                    stack.push((path, depth + 1));
                } else if ft.is_file() {
                    results.push(path.to_string_lossy().into_owned());
                    if results.len() >= 1500 {
                        break;
                    }
                }
            }
        }
        results
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn list_dirs() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let root = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        let mut results = Vec::new();
        let mut stack = vec![(root, 0usize)];
        while let Some((dir, depth)) = stack.pop() {
            if results.len() >= 1500 || depth > 4 {
                continue;
            }
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() || !ft.is_dir() {
                    continue;
                }
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if SKIP_WALK_NAMES.contains(&name_str.as_ref())
                    || (depth == 0 && name_str.starts_with('.'))
                {
                    continue;
                }
                let path = entry.path();
                results.push(path.to_string_lossy().into_owned());
                if results.len() >= 1500 {
                    break;
                }
                stack.push((path, depth + 1));
            }
        }
        results.sort();
        results
    })
    .await
    .unwrap_or_default()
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
