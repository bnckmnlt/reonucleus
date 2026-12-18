use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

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
    ".venv",
    "venv",
    "__pycache__",
    ".gradle",
    ".m2",
    "go",
    "dist",
    "AppData",
    "Library",
    "OneDrive",
    ".Trash",
    "Trash",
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
    let truncated = len > max_bytes;
    if truncated {
        file.seek(SeekFrom::End(-(max_bytes as i64)))?;
    }
    let mut buf = Vec::with_capacity(len.min(max_bytes) as usize);
    file.read_to_end(&mut buf)?;
    if truncated {
        if let Some(nl) = buf.iter().position(|&b| b == b'\n') {
            buf.drain(..=nl);
        } else {
            buf.clear();
        }
    }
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

fn walk_home_entries(
    root: PathBuf,
    want_dirs: bool,
    max_results: usize,
    max_visited_dirs: usize,
    timeout: Duration,
) -> Vec<String> {
    let deadline = Instant::now() + timeout;
    let mut results = Vec::new();
    let mut visited_dirs = 0usize;
    let mut stack = vec![(root, 0usize)];

    while let Some((dir, depth)) = stack.pop() {
        if results.len() >= max_results
            || visited_dirs >= max_visited_dirs
            || depth > 4
            || Instant::now() >= deadline
        {
            continue;
        }
        visited_dirs += 1;
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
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
            if ft.is_dir() {
                if want_dirs {
                    results.push(path.to_string_lossy().into_owned());
                    if results.len() >= max_results {
                        break;
                    }
                }
                stack.push((path, depth + 1));
            } else if !want_dirs && ft.is_file() {
                results.push(path.to_string_lossy().into_owned());
                if results.len() >= max_results {
                    break;
                }
            }
        }
    }

    if want_dirs {
        results.sort();
    }
    results
}

#[tauri::command]
pub async fn list_files() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let root = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        walk_home_entries(root, false, 1500, 2500, Duration::from_millis(1800))
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn list_dirs() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let root = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
        walk_home_entries(root, true, 1500, 2500, Duration::from_millis(1800))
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

    #[test]
    fn walk_home_entries_skips_ignored_dirs_and_respects_mode() {
        let temp = crate::installer::TempDirGuard::create().unwrap();
        let root = temp.path();
        fs::create_dir_all(root.join("project/src")).unwrap();
        fs::create_dir_all(root.join("project/.venv/bin")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::write(root.join("project/src/main.rs"), "fn main() {}").unwrap();
        fs::write(root.join("project/.venv/bin/python"), "").unwrap();

        let files = walk_home_entries(root.to_path_buf(), false, 100, 100, Duration::from_secs(2));
        assert!(files.iter().any(|p| p.ends_with("main.rs")));
        assert!(!files.iter().any(|p| p.contains(".venv")));

        let dirs = walk_home_entries(root.to_path_buf(), true, 100, 100, Duration::from_secs(2));
        assert!(dirs.iter().any(|p| p.ends_with("src")));
        assert!(!dirs.iter().any(|p| p.contains("node_modules")));
        assert!(!dirs.iter().any(|p| p.contains(".venv")));
    }

    #[test]
    fn read_tail_bytes_discards_truncated_leading_line() {
        let temp = crate::installer::TempDirGuard::create().unwrap();
        let hist = temp.path().join("hist.txt");
        fs::write(&hist, b"echo never run rm -rf /important\ngit status\ncargo test\n").unwrap();

        let tail = read_tail_bytes(&hist, 32).unwrap();
        let text = String::from_utf8_lossy(&tail);
        assert_eq!(text, "git status\ncargo test\n");
    }
}
