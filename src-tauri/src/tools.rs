use serde::Serialize;
use std::env;
use std::ffi::OsStr;

#[derive(Serialize, Clone)]
pub struct ToolStatus {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub installed: bool,
    pub install_cmd: String,
}

fn is_in_paths(bin: &str, path_var: &OsStr) -> bool {
    let candidates: Vec<String> = if cfg!(windows) {
        vec![
            bin.to_string(),
            format!("{bin}.exe"),
            format!("{bin}.cmd"),
        ]
    } else {
        vec![bin.to_string()]
    };

    env::split_paths(path_var).any(|dir| candidates.iter().any(|c| dir.join(c).is_file()))
}

fn is_installed(bin: &str) -> bool {
    env::var_os("PATH")
        .map(|path_var| is_in_paths(bin, &path_var))
        .unwrap_or(false)
}

#[tauri::command]
pub fn check_tools() -> Vec<ToolStatus> {
    let specs: &[(&str, &str, &str, &str, &str, &str)] = &[
        (
            "starship",
            "Starship Prompt",
            "Fast, customizable Rust shell prompt",
            "Recommended",
            "curl -sS https://starship.rs/install.sh | sh -s -- -y",
            "winget install --id Starship.Starship -e",
        ),
        (
            "zoxide",
            "Zoxide (zi)",
            "Smarter cd command with Alt+Z interactive jump",
            "Recommended",
            "curl -sSfL https://raw.githubusercontent.com/ajeetdsouza/zoxide/main/install.sh | sh",
            "winget install --id ajeetdsouza.zoxide -e",
        ),
        (
            "fzf",
            "fzf",
            "Command-line fuzzy finder",
            "Recommended",
            "sudo apt-get update && sudo apt-get install -y fzf",
            "winget install --id junegunn.fzf -e",
        ),
        (
            "ollama",
            "Ollama",
            "Run local AI models offline",
            "AI Backend",
            "curl -fsSL https://ollama.com/install.sh | sh",
            "winget install --id Ollama.Ollama -e",
        ),
        (
            "claude",
            "Claude Code CLI",
            "Fast AI assistant backend for Alt+A",
            "AI Backend",
            "npm install -g @anthropic-ai/claude-code",
            "npm install -g @anthropic-ai/claude-code",
        ),
    ];

    specs
        .iter()
        .map(|&(id, name, description, category, unix_cmd, win_cmd)| ToolStatus {
            id: id.to_string(),
            name: name.to_string(),
            description: description.to_string(),
            category: category.to_string(),
            installed: is_installed(id),
            install_cmd: if cfg!(windows) { win_cmd } else { unix_cmd }.to_string(),
        })
        .collect()
}

#[derive(Serialize, Clone)]
pub struct ShellOption {
    pub id: String,
    pub label: String,
    pub path: String,
}

#[tauri::command]
pub fn list_shells() -> Vec<ShellOption> {
    let mut shells = vec![ShellOption {
        id: "auto".to_string(),
        label: "Auto (System Default)".to_string(),
        path: String::new(),
    }];

    #[cfg(windows)]
    {
        if is_installed("pwsh") {
            shells.push(ShellOption {
                id: "pwsh".to_string(),
                label: "PowerShell 7 (pwsh)".to_string(),
                path: "pwsh.exe".to_string(),
            });
        }
        shells.push(ShellOption {
            id: "powershell".to_string(),
            label: "Windows PowerShell".to_string(),
            path: "powershell.exe".to_string(),
        });
        for git_bash in [
            r"C:\Program Files\Git\bin\bash.exe",
            r"C:\Program Files (x86)\Git\bin\bash.exe",
        ] {
            if std::path::Path::new(git_bash).is_file() {
                shells.push(ShellOption {
                    id: "git-bash".to_string(),
                    label: "Git Bash".to_string(),
                    path: git_bash.to_string(),
                });
                break;
            }
        }
        if is_installed("wsl") {
            shells.push(ShellOption {
                id: "wsl".to_string(),
                label: "WSL (Linux)".to_string(),
                path: "wsl.exe".to_string(),
            });
        }
        shells.push(ShellOption {
            id: "cmd".to_string(),
            label: "Command Prompt (cmd)".to_string(),
            path: "cmd.exe".to_string(),
        });
    }

    #[cfg(unix)]
    {
        for &(id, label, bin) in &[
            ("bash", "Bash", "bash"),
            ("zsh", "Zsh", "zsh"),
            ("fish", "Fish", "fish"),
            ("nu", "Nushell", "nu"),
            ("sh", "POSIX sh", "sh"),
        ] {
            if is_installed(bin) {
                shells.push(ShellOption {
                    id: id.to_string(),
                    label: label.to_string(),
                    path: bin.to_string(),
                });
            }
        }
    }

    shells
}

const MAX_CLIPBOARD_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const MAX_CLIPBOARD_TEXT_BYTES: usize = 5 * 1024 * 1024;
static CLIPBOARD_IMAGE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[tauri::command]
pub fn save_clipboard_image(bytes: Vec<u8>) -> Result<String, String> {
    use std::fs::OpenOptions;
    use std::io::Write;
    use std::sync::atomic::Ordering;
    use std::time::{SystemTime, UNIX_EPOCH};

    if bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
        return Err("Clipboard image exceeds 20 MB limit".to_string());
    }

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let pid = std::process::id();
    let seq = CLIPBOARD_IMAGE_SEQ.fetch_add(1, Ordering::Relaxed);
    let path = env::temp_dir().join(format!("reonucleus-paste-{ts}-{pid}-{seq}.png"));

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(&path)
        .map_err(|e| format!("failed to write clipboard image: {e}"))?;
    file.write_all(&bytes)
        .map_err(|e| format!("failed to write clipboard image: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

fn run_clipboard_write(cmd: &str, args: &[&str], text: &str) -> Result<(), String> {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let mut child = Command::new(cmd)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Failed to start clipboard command".to_string())?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(text.as_bytes())
            .map_err(|_| "Failed to write to clipboard".to_string())?;
    }

    let status = child
        .wait()
        .map_err(|_| "Failed to wait for clipboard command".to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("Clipboard command exited with error".to_string())
    }
}

#[tauri::command]
pub fn clipboard_write_text(text: String) -> Result<(), String> {
    if text.len() > MAX_CLIPBOARD_TEXT_BYTES {
        return Err("Clipboard text exceeds 5 MB limit".to_string());
    }

    #[cfg(unix)]
    {
        let (cmd, args): (&str, &[&str]) =
            if env::var_os("WAYLAND_DISPLAY").is_some() && is_installed("wl-copy") {
                ("wl-copy", &[])
            } else if is_installed("xclip") {
                ("xclip", &["-selection", "clipboard"])
            } else if is_installed("xsel") {
                ("xsel", &["--clipboard", "--input"])
            } else {
                return Err("No system clipboard tool found".to_string());
            };
        run_clipboard_write(cmd, args, &text)
    }

    #[cfg(windows)]
    {
        run_clipboard_write(
            "powershell.exe",
            &[
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Set-Clipboard -Value ([Console]::In.ReadToEnd())",
            ],
            &text,
        )
    }
}

#[tauri::command]
pub fn clipboard_read_text() -> Result<String, String> {
    use std::process::Command;

    #[cfg(unix)]
    let (cmd, args): (&str, &[&str]) =
        if env::var_os("WAYLAND_DISPLAY").is_some() && is_installed("wl-paste") {
            ("wl-paste", &["--no-newline"])
        } else if is_installed("xclip") {
            ("xclip", &["-selection", "clipboard", "-o"])
        } else if is_installed("xsel") {
            ("xsel", &["--clipboard", "--output"])
        } else {
            return Err("No system clipboard tool found".to_string());
        };

    #[cfg(windows)]
    let (cmd, args): (&str, &[&str]) = (
        "powershell.exe",
        &[
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-Clipboard -Raw",
        ],
    );

    let out = Command::new(cmd)
        .args(args)
        .output()
        .map_err(|_| "Failed to read from system clipboard".to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err("Clipboard command exited with error".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn detects_binary_in_path() {
        let dir = env::temp_dir().join(format!("warp-term-tools-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let bin_path = dir.join("fake-tool");
        fs::write(&bin_path, "").unwrap();

        let path_var = env::join_paths([&dir]).unwrap();
        assert!(is_in_paths("fake-tool", &path_var));
        assert!(!is_in_paths("missing-tool", &path_var));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn check_tools_returns_expected_ids() {
        let tools = check_tools();
        let ids: Vec<&str> = tools.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, vec!["starship", "zoxide", "fzf", "ollama", "claude"]);
    }

    #[test]
    fn clipboard_write_text_rejects_oversized_payload() {
        let oversized = "a".repeat(MAX_CLIPBOARD_TEXT_BYTES + 1);
        let err = clipboard_write_text(oversized).unwrap_err();
        assert_eq!(err, "Clipboard text exceeds 5 MB limit");
    }
}
