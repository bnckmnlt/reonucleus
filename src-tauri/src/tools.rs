use serde::Serialize;
use std::env;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone)]
pub struct ToolStatus {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub installed: bool,
    pub default_selected: bool,
    pub install_cmd: String,
}

#[cfg(unix)]
pub fn managed_prefix_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(env::temp_dir)
        .join(".local")
}

#[cfg(unix)]
pub fn managed_bin_dir() -> PathBuf {
    managed_prefix_dir().join("bin")
}

#[cfg(windows)]
pub fn managed_root_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(env::temp_dir)
        .join("Reonucleus")
}

#[cfg(windows)]
pub fn managed_bin_dir() -> PathBuf {
    managed_root_dir().join("bin")
}

#[cfg(windows)]
pub fn managed_ollama_dir() -> PathBuf {
    managed_root_dir().join("ollama")
}

fn extra_search_dirs() -> Vec<PathBuf> {
    #[cfg(unix)]
    {
        vec![
            managed_bin_dir(),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/bin"),
        ]
    }
    #[cfg(windows)]
    {
        let mut dirs = vec![managed_bin_dir(), managed_ollama_dir()];
        if let Some(local) = dirs::data_local_dir() {
            dirs.push(local.join("Programs").join("Ollama"));
            dirs.push(local.join("Microsoft").join("WinGet").join("Links"));
        }
        if let Some(home) = dirs::home_dir() {
            dirs.push(home.join(".local").join("bin"));
            dirs.push(home.join("scoop").join("shims"));
        }
        if let Some(roaming) = dirs::data_dir() {
            dirs.push(roaming.join("npm"));
        }
        dirs
    }
}

fn find_binary_in_dir(dir: &Path, bin: &str) -> Option<PathBuf> {
    let candidates: Vec<String> = if cfg!(windows) {
        vec![
            bin.to_string(),
            format!("{bin}.exe"),
            format!("{bin}.cmd"),
        ]
    } else {
        vec![bin.to_string()]
    };

    candidates
        .into_iter()
        .map(|c| dir.join(c))
        .find(|p| p.is_file())
}

#[cfg(test)]
fn is_in_paths(bin: &str, path_var: &std::ffi::OsStr) -> bool {
    env::split_paths(path_var).any(|dir| find_binary_in_dir(&dir, bin).is_some())
}

pub fn resolve_tool_binary(bin: &str) -> Option<PathBuf> {
    if let Some(path_var) = env::var_os("PATH") {
        for dir in env::split_paths(&path_var) {
            if let Some(found) = find_binary_in_dir(&dir, bin) {
                return Some(found);
            }
        }
    }
    for dir in extra_search_dirs() {
        if let Some(found) = find_binary_in_dir(&dir, bin) {
            return Some(found);
        }
    }
    None
}

pub fn augmented_path_env() -> OsString {
    let mut dirs = Vec::new();
    let mut push_unique = |dir: PathBuf| {
        if !dir.as_os_str().is_empty() && !dirs.iter().any(|existing| existing == &dir) {
            dirs.push(dir);
        }
    };

    push_unique(managed_bin_dir());
    #[cfg(windows)]
    {
        push_unique(managed_ollama_dir());
        if let Some(local) = dirs::data_local_dir() {
            push_unique(local.join("Programs").join("Ollama"));
        }
    }

    if let Some(current) = env::var_os("PATH") {
        for dir in env::split_paths(&current) {
            push_unique(dir);
        }
    }

    env::join_paths(dirs).unwrap_or_else(|_| env::var_os("PATH").unwrap_or_default())
}

pub fn ollama_manifest_rel_path(model: &str) -> Option<PathBuf> {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (repo, tag) = match trimmed.split_once(':') {
        Some((r, t)) if !t.is_empty() => (r, t),
        Some((r, _)) => (r, "latest"),
        None => (trimmed, "latest"),
    };
    if repo.is_empty() {
        return None;
    }
    let (ns, name) = match repo.split_once('/') {
        Some((ns, name)) if !ns.is_empty() && !name.is_empty() => (ns, name),
        Some(_) => return None,
        None => ("library", repo),
    };
    Some(
        PathBuf::from("manifests")
            .join("registry.ollama.ai")
            .join(ns)
            .join(name)
            .join(tag),
    )
}

pub fn is_ollama_model_pulled(model: &str) -> bool {
    let Some(rel) = ollama_manifest_rel_path(model) else {
        return false;
    };
    if let Some(models_dir) = env::var_os("OLLAMA_MODELS") {
        if !models_dir.is_empty() && PathBuf::from(models_dir).join(&rel).is_file() {
            return true;
        }
    }
    if dirs::home_dir()
        .map(|home| home.join(".ollama").join("models").join(&rel).is_file())
        .unwrap_or(false)
    {
        return true;
    }
    #[cfg(unix)]
    {
        for sys_dir in [
            "/usr/share/ollama/.ollama/models",
            "/var/lib/ollama/.ollama/models",
        ] {
            if Path::new(sys_dir).join(&rel).is_file() {
                return true;
            }
        }
    }
    crate::ai::is_model_in_running_ollama(model)
}

fn is_installed(bin: &str) -> bool {
    resolve_tool_binary(bin).is_some()
}

pub fn check_tools_sync() -> Vec<ToolStatus> {
    let has_ollama_bin = resolve_tool_binary("ollama").is_some();
    let has_qwen = is_ollama_model_pulled(crate::config::DEFAULT_OLLAMA_MODEL);
    let ollama_desc = if has_ollama_bin && !has_qwen {
        "Ollama CLI detected — click Install to pull Qwen3 1.7B fast reasoning model in background"
    } else {
        "Built-in local AI engine & fast reasoning model for Alt+A (headless CLI, no subscription)"
    };

    vec![
        ToolStatus {
            id: "ollama".to_string(),
            name: "Ollama + Qwen3 1.7B".to_string(),
            description: ollama_desc.to_string(),
            category: "Recommended".to_string(),
            installed: has_ollama_bin && has_qwen,
            default_selected: true,
            install_cmd: "Headless background setup (ollama CLI + qwen3:1.7b)".to_string(),
        },
        ToolStatus {
            id: "starship".to_string(),
            name: "Starship Prompt".to_string(),
            description: "Fast, customizable Rust shell prompt".to_string(),
            category: "Recommended".to_string(),
            installed: is_installed("starship"),
            default_selected: true,
            install_cmd: "Headless background setup (starship binary)".to_string(),
        },
        ToolStatus {
            id: "zoxide".to_string(),
            name: "Zoxide (zi)".to_string(),
            description: "Smarter cd command with Alt+Z interactive jump".to_string(),
            category: "Recommended".to_string(),
            installed: is_installed("zoxide"),
            default_selected: true,
            install_cmd: "Headless background setup (zoxide binary)".to_string(),
        },
        ToolStatus {
            id: "fzf".to_string(),
            name: "fzf".to_string(),
            description: "Command-line fuzzy finder".to_string(),
            category: "Recommended".to_string(),
            installed: is_installed("fzf"),
            default_selected: true,
            install_cmd: "Headless background setup (fzf binary)".to_string(),
        },
        ToolStatus {
            id: "claude".to_string(),
            name: "Claude Code CLI".to_string(),
            description: "Optional Anthropic CLI (requires active subscription & Node.js)"
                .to_string(),
            category: "Optional Cloud CLI".to_string(),
            installed: is_installed("claude"),
            default_selected: false,
            install_cmd: "npm install -g @anthropic-ai/claude-code".to_string(),
        },
    ]
}

#[tauri::command]
pub async fn check_tools() -> Vec<ToolStatus> {
    tauri::async_runtime::spawn_blocking(check_tools_sync)
        .await
        .unwrap_or_default()
}

#[derive(Serialize, Clone)]
pub struct ShellOption {
    pub id: String,
    pub label: String,
    pub path: String,
}

pub fn list_shells_sync() -> Vec<ShellOption> {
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

#[tauri::command]
pub async fn list_shells() -> Vec<ShellOption> {
    tauri::async_runtime::spawn_blocking(list_shells_sync)
        .await
        .unwrap_or_default()
}

const MAX_CLIPBOARD_IMAGE_BYTES: usize = 20 * 1024 * 1024;
const MAX_CLIPBOARD_TEXT_BYTES: usize = 5 * 1024 * 1024;
static CLIPBOARD_IMAGE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static LAST_INTERNAL_CLIPBOARD: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

pub enum ClipboardPasteAction {
    SendCtrlV,
    PasteText(String),
    Empty,
}

#[cfg(any(unix, test))]
pub fn find_preferred_text_mime<'a>(types: &[&'a str]) -> Option<&'a str> {
    const PRIORITY: &[&str] = &[
        "text/plain;charset=utf-8",
        "text/plain;charset=UTF-8",
        "text/plain",
        "UTF8_STRING",
        "STRING",
        "TEXT",
    ];
    for &wanted in PRIORITY {
        if let Some(&found) = types.iter().find(|&&t| t == wanted) {
            return Some(found);
        }
    }
    None
}

#[cfg(any(unix, test))]
pub fn find_preferred_image_mime<'a>(types: &[&'a str]) -> Option<(&'a str, &'static str)> {
    const PRIORITY: &[(&str, &str)] = &[
        ("image/png", "png"),
        ("image/jpeg", "jpg"),
        ("image/jpg", "jpg"),
        ("image/webp", "webp"),
        ("image/gif", "gif"),
        ("image/bmp", "bmp"),
    ];
    for &(wanted, ext) in PRIORITY {
        if let Some(&found) = types.iter().find(|&&t| t == wanted) {
            return Some((found, ext));
        }
    }
    types
        .iter()
        .find(|&&t| t.starts_with("image/") && !t.contains("svg") && !t.contains("xml"))
        .map(|&t| (t, "png"))
}

#[cfg(any(unix, test))]
pub fn looks_like_binary_image(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(b"\xff\xd8\xff")
        || bytes.starts_with(b"GIF87a")
        || bytes.starts_with(b"GIF89a")
        || (bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
        || bytes.iter().take(512).any(|&b| b == 0)
}

#[cfg(any(unix, test))]
fn decode_hex_pair(hi: u8, lo: u8) -> Option<u8> {
    let h = (hi as char).to_digit(16)?;
    let l = (lo as char).to_digit(16)?;
    Some(((h << 4) | l) as u8)
}

#[cfg(any(unix, test))]
fn percent_decode_utf8(input: &str) -> String {
    let raw = input.as_bytes();
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        let decoded = if raw[i] == b'%' && i + 2 < raw.len() {
            decode_hex_pair(raw[i + 1], raw[i + 2])
        } else {
            None
        };
        if let Some(byte) = decoded {
            out.push(byte);
            i += 3;
        } else {
            out.push(raw[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(any(unix, test))]
pub fn parse_file_uri_list(raw: &str) -> Vec<String> {
    let mut paths = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let rest = if let Some(r) = trimmed.strip_prefix("file://localhost") {
            r
        } else if let Some(r) = trimmed.strip_prefix("file://") {
            r
        } else {
            continue;
        };
        #[cfg(windows)]
        let rest = {
            let bytes = rest.as_bytes();
            if bytes.len() >= 3
                && bytes[0] == b'/'
                && bytes[1].is_ascii_alphabetic()
                && bytes[2] == b':'
            {
                &rest[1..]
            } else {
                rest
            }
        };
        let decoded = percent_decode_utf8(rest);
        if !decoded.is_empty() {
            paths.push(decoded);
        }
    }
    paths
}

pub fn format_paste_path(path: &str) -> String {
    if !path.is_empty()
        && path
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '\\' | '.' | '_' | '-' | ':'))
    {
        return path.to_string();
    }
    #[cfg(unix)]
    {
        format!("'{}'", path.replace('\'', "'\\''"))
    }
    #[cfg(windows)]
    {
        format!("\"{}\"", path.replace('"', "\"\""))
    }
}

pub fn sanitize_paste_text(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\u{00a0}', " ")
        .replace('\0', "")
        .replace("\x1b[200~", "")
        .replace("\x1b[201~", "")
        .replace("\u{009b}200~", "")
        .replace("\u{009b}201~", "")
        .trim_end_matches(['\n', '\r'])
        .to_string()
}

pub fn cleanup_stale_clipboard_images() {
    let Ok(entries) = std::fs::read_dir(env::temp_dir()) else {
        return;
    };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() || !ft.is_file() {
            continue;
        }
        let name = entry.file_name();
        if !name.to_string_lossy().starts_with("reonucleus-paste-") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let Ok(modified) = meta.modified() else {
            continue;
        };
        let Ok(age) = now.duration_since(modified) else {
            continue;
        };
        if age.as_secs() > 24 * 3600 {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn next_clipboard_image_path(ext: &str) -> std::path::PathBuf {
    use std::sync::atomic::Ordering;
    use std::time::{SystemTime, UNIX_EPOCH};

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let pid = std::process::id();
    let seq = CLIPBOARD_IMAGE_SEQ.fetch_add(1, Ordering::Relaxed);
    env::temp_dir().join(format!("reonucleus-paste-{ts}-{pid}-{seq}.{ext}"))
}

pub fn save_clipboard_image_ext(bytes: &[u8], ext: &str) -> Result<String, String> {
    use std::fs::OpenOptions;
    use std::io::Write;

    if bytes.is_empty() {
        return Err("Clipboard image is empty".to_string());
    }
    if bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
        return Err("Clipboard image exceeds 20 MB limit".to_string());
    }

    let path = next_clipboard_image_path(ext);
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
    file.write_all(bytes)
        .map_err(|e| format!("failed to write clipboard image: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn save_clipboard_image(bytes: Vec<u8>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || save_clipboard_image_ext(&bytes, "png"))
        .await
        .map_err(|e| format!("Clipboard image task failed: {e}"))?
}

fn fallback_internal_clipboard() -> Option<String> {
    LAST_INTERNAL_CLIPBOARD
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .filter(|s| !s.is_empty())
}

fn run_clipboard_write(cmd: &str, args: &[&str], text: &str) -> Result<(), String> {
    let mut command = std::process::Command::new(cmd);
    command.args(args);
    crate::proc_util::run_write_with_timeout(
        command,
        text.as_bytes(),
        std::time::Duration::from_millis(2500),
    )
}

pub fn clipboard_write_text_sync(text: String) -> Result<(), String> {
    if text.len() > MAX_CLIPBOARD_TEXT_BYTES {
        return Err("Clipboard text exceeds 5 MB limit".to_string());
    }

    if let Ok(mut guard) = LAST_INTERNAL_CLIPBOARD.lock() {
        *guard = Some(text.clone());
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
pub async fn clipboard_write_text(text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || clipboard_write_text_sync(text))
        .await
        .map_err(|e| format!("Clipboard write task failed: {e}"))?
}

#[cfg(unix)]
enum UnixClipboardBackend {
    WlPaste,
    Xclip,
    Xsel,
}

#[cfg(unix)]
fn detect_unix_clipboard_backend() -> Result<UnixClipboardBackend, String> {
    if env::var_os("WAYLAND_DISPLAY").is_some() && is_installed("wl-paste") {
        Ok(UnixClipboardBackend::WlPaste)
    } else if is_installed("xclip") {
        Ok(UnixClipboardBackend::Xclip)
    } else if is_installed("xsel") {
        Ok(UnixClipboardBackend::Xsel)
    } else {
        Err("No system clipboard tool found".to_string())
    }
}

#[cfg(unix)]
fn unix_clipboard_list_types(backend: &UnixClipboardBackend) -> Result<Vec<String>, String> {
    use std::process::Command;

    let cmd = match backend {
        UnixClipboardBackend::WlPaste => {
            let mut c = Command::new("wl-paste");
            c.arg("--list-types");
            c
        }
        UnixClipboardBackend::Xclip => {
            let mut c = Command::new("xclip");
            c.args(["-selection", "clipboard", "-t", "TARGETS", "-o"]);
            c
        }
        UnixClipboardBackend::Xsel => return Ok(Vec::new()),
    };

    let out = crate::proc_util::run_with_timeout(
        cmd,
        std::time::Duration::from_millis(2500),
        256 * 1024,
    )
    .map_err(|e| format!("Failed to read from system clipboard: {e}"))?;

    if !out.success {
        return Ok(Vec::new());
    }
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect())
}

#[cfg(unix)]
fn unix_clipboard_read_mime(
    backend: &UnixClipboardBackend,
    mime: &str,
    no_newline: bool,
) -> Result<Vec<u8>, String> {
    use std::process::Command;

    let cmd = match backend {
        UnixClipboardBackend::WlPaste => {
            let mut c = Command::new("wl-paste");
            if no_newline {
                c.arg("--no-newline");
            }
            c.args(["--type", mime]);
            c
        }
        UnixClipboardBackend::Xclip => {
            let mut c = Command::new("xclip");
            c.args(["-selection", "clipboard", "-t", mime, "-o"]);
            c
        }
        UnixClipboardBackend::Xsel => {
            let mut c = Command::new("xsel");
            c.args(["--clipboard", "--output"]);
            c
        }
    };

    let out = crate::proc_util::run_with_timeout(
        cmd,
        std::time::Duration::from_millis(2500),
        MAX_CLIPBOARD_IMAGE_BYTES,
    )
    .map_err(|e| format!("Failed to read from system clipboard: {e}"))?;

    if out.success {
        Ok(out.stdout)
    } else {
        Err("Clipboard command exited with error".to_string())
    }
}

pub fn clipboard_read_text_sync() -> Result<String, String> {
    let res: Result<String, String> = (|| {
        #[cfg(unix)]
        {
            let backend = detect_unix_clipboard_backend()?;
            let bytes = match backend {
                UnixClipboardBackend::WlPaste | UnixClipboardBackend::Xclip => {
                    let types = unix_clipboard_list_types(&backend)?;
                    let type_refs: Vec<&str> = types.iter().map(String::as_str).collect();
                    let Some(mime) = find_preferred_text_mime(&type_refs) else {
                        return Ok(String::new());
                    };
                    unix_clipboard_read_mime(&backend, mime, true)?
                }
                UnixClipboardBackend::Xsel => unix_clipboard_read_mime(&backend, "", true)?,
            };
            if looks_like_binary_image(&bytes) {
                return Ok(String::new());
            }
            Ok(String::from_utf8_lossy(&bytes).into_owned())
        }

        #[cfg(windows)]
        {
            use std::process::Command;

            let mut cmd = Command::new("powershell.exe");
            cmd.args([
                "-Sta",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; if ([Windows.Forms.Clipboard]::ContainsText()) { [Console]::Out.Write([Windows.Forms.Clipboard]::GetText()) }",
            ]);
            let out = crate::proc_util::run_with_timeout(
                cmd,
                std::time::Duration::from_millis(2500),
                MAX_CLIPBOARD_TEXT_BYTES,
            )
            .map_err(|e| format!("Failed to read from system clipboard: {e}"))?;
            if out.success {
                Ok(String::from_utf8_lossy(&out.stdout).into_owned())
            } else {
                Err("Clipboard command exited with error".to_string())
            }
        }
    })();

    match res {
        Ok(s) => Ok(s),
        Err(err) => fallback_internal_clipboard().ok_or(err),
    }
}

#[tauri::command]
pub async fn clipboard_read_text() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(clipboard_read_text_sync)
        .await
        .map_err(|e| format!("Clipboard read task failed: {e}"))?
}

#[cfg(unix)]
fn try_read_unix_uri_list(backend: &UnixClipboardBackend, type_refs: &[&str]) -> Option<String> {
    let &uri_mime = type_refs
        .iter()
        .find(|&&t| t.eq_ignore_ascii_case("text/uri-list"))?;
    let raw = unix_clipboard_read_mime(backend, uri_mime, true).ok()?;
    let raw_str = String::from_utf8_lossy(&raw);
    let existing: Vec<String> = parse_file_uri_list(&raw_str)
        .into_iter()
        .filter(|p| std::path::Path::new(p).exists())
        .map(|p| format_paste_path(&p))
        .collect();
    if existing.is_empty() {
        None
    } else {
        Some(existing.join(" "))
    }
}

pub fn read_clipboard_for_paste(
    interactive_cli: bool,
    shell_pid: Option<u32>,
) -> Result<ClipboardPasteAction, String> {
    let res: Result<ClipboardPasteAction, String> = (|| {
        #[cfg(unix)]
        {
            let _ = shell_pid;
            let backend = detect_unix_clipboard_backend()?;
            match backend {
                UnixClipboardBackend::WlPaste | UnixClipboardBackend::Xclip => {
                    let types = unix_clipboard_list_types(&backend)?;
                    let type_refs: Vec<&str> = types.iter().map(String::as_str).collect();

                    if let Some(joined) = try_read_unix_uri_list(&backend, &type_refs) {
                        return Ok(ClipboardPasteAction::PasteText(joined));
                    }

                    let text_mime = find_preferred_text_mime(&type_refs);
                    let image_mime = find_preferred_image_mime(&type_refs);

                    match (image_mime, text_mime) {
                        (Some((mime, ext)), None) => {
                            if interactive_cli {
                                return Ok(ClipboardPasteAction::SendCtrlV);
                            }
                            let bytes = unix_clipboard_read_mime(&backend, mime, false)?;
                            let saved_path = save_clipboard_image_ext(&bytes, ext)?;
                            Ok(ClipboardPasteAction::PasteText(format_paste_path(
                                &saved_path,
                            )))
                        }
                        (_, Some(mime)) => {
                            let bytes = unix_clipboard_read_mime(&backend, mime, true)?;
                            if looks_like_binary_image(&bytes) {
                                return Ok(ClipboardPasteAction::Empty);
                            }
                            let text = String::from_utf8_lossy(&bytes).into_owned();
                            if text.is_empty() {
                                Ok(ClipboardPasteAction::Empty)
                            } else {
                                Ok(ClipboardPasteAction::PasteText(text))
                            }
                        }
                        _ => Ok(ClipboardPasteAction::Empty),
                    }
                }
                UnixClipboardBackend::Xsel => {
                    let text = clipboard_read_text_sync()?;
                    if text.is_empty() {
                        Ok(ClipboardPasteAction::Empty)
                    } else {
                        Ok(ClipboardPasteAction::PasteText(text))
                    }
                }
            }
        }

        #[cfg(windows)]
        {
            use std::process::Command;

            let img_path = next_clipboard_image_path("png");
            let img_path_str = img_path.to_string_lossy().into_owned();
            let script = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
if ([Windows.Forms.Clipboard]::ContainsFileDropList()) {
  $files = [Windows.Forms.Clipboard]::GetFileDropList()
  if ($files.Count -gt 0) {
    [Console]::Out.Write("FILES:")
    [Console]::Out.Write(($files -join "`n"))
    exit 0
  }
}
if ([Windows.Forms.Clipboard]::ContainsText()) {
  [Console]::Out.Write("TEXT:")
  [Console]::Out.Write([Windows.Forms.Clipboard]::GetText())
  exit 0
}
if ([Windows.Forms.Clipboard]::ContainsImage()) {
  $isCli = ($env:REONUCLEUS_IS_CLI -eq '1')
  $pidVal = 0
  [void][int]::TryParse($env:REONUCLEUS_SHELL_PID, [ref]$pidVal)
  if (-not $isCli -and $pidVal -gt 0) {
    $child = Get-CimInstance Win32_Process -Filter "ParentProcessId = $pidVal AND Name <> 'conhost.exe' AND Name <> 'OpenConsole.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($child -ne $null) { $isCli = $true }
  }
  if ($isCli) {
    [Console]::Out.Write("CTRL_V")
    exit 0
  }
  $img = [Windows.Forms.Clipboard]::GetImage()
  if ($img -ne $null) {
    $img.Save($env:REONUCLEUS_IMG_PATH, [System.Drawing.Imaging.ImageFormat]::Png)
    $img.Dispose()
    [Console]::Out.Write("SAVED")
    exit 0
  }
}
"#;
            let mut cmd = Command::new("powershell.exe");
            cmd.env("REONUCLEUS_IS_CLI", if interactive_cli { "1" } else { "0" })
                .env("REONUCLEUS_SHELL_PID", shell_pid.unwrap_or(0).to_string())
                .env("REONUCLEUS_IMG_PATH", &img_path_str)
                .args(["-Sta", "-NoProfile", "-NonInteractive", "-Command", script]);
            let out = crate::proc_util::run_with_timeout(
                cmd,
                std::time::Duration::from_millis(2500),
                MAX_CLIPBOARD_TEXT_BYTES,
            )
            .map_err(|e| format!("Failed to read from system clipboard: {e}"))?;

            if !out.success {
                return Err("Clipboard command exited with error".to_string());
            }
            let stdout = String::from_utf8_lossy(&out.stdout);
            if let Some(rest) = stdout.strip_prefix("FILES:") {
                let paths: Vec<String> = rest
                    .lines()
                    .map(str::trim)
                    .filter(|p| !p.is_empty())
                    .map(format_paste_path)
                    .collect();
                if paths.is_empty() {
                    return Ok(ClipboardPasteAction::Empty);
                }
                return Ok(ClipboardPasteAction::PasteText(paths.join(" ")));
            }
            if let Some(rest) = stdout.strip_prefix("TEXT:") {
                if rest.is_empty() {
                    return Ok(ClipboardPasteAction::Empty);
                }
                return Ok(ClipboardPasteAction::PasteText(rest.to_string()));
            }
            if stdout == "CTRL_V" {
                return Ok(ClipboardPasteAction::SendCtrlV);
            }
            if stdout == "SAVED" {
                let meta = std::fs::metadata(&img_path)
                    .map_err(|e| format!("failed to stat clipboard image: {e}"))?;
                if meta.len() == 0 || meta.len() > MAX_CLIPBOARD_IMAGE_BYTES as u64 {
                    let _ = std::fs::remove_file(&img_path);
                    return Err("Clipboard image size invalid".to_string());
                }
                return Ok(ClipboardPasteAction::PasteText(format_paste_path(
                    &img_path_str,
                )));
            }
            Ok(ClipboardPasteAction::Empty)
        }
    })();

    match res {
        Ok(action) => Ok(action),
        Err(err) => match fallback_internal_clipboard() {
            Some(text) => Ok(ClipboardPasteAction::PasteText(text)),
            None => Err(err),
        },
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
        let tools = check_tools_sync();
        let ids: Vec<&str> = tools.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, vec!["ollama", "starship", "zoxide", "fzf", "claude"]);
        assert!(tools[0].default_selected);
        assert!(!tools[4].default_selected);
    }

    #[test]
    fn ollama_manifest_rel_path_parses_tags_and_namespaces() {
        assert_eq!(
            ollama_manifest_rel_path("qwen3:1.7b"),
            Some(
                PathBuf::from("manifests")
                    .join("registry.ollama.ai")
                    .join("library")
                    .join("qwen3")
                    .join("1.7b")
            )
        );
        assert_eq!(
            ollama_manifest_rel_path("llama3.2"),
            Some(
                PathBuf::from("manifests")
                    .join("registry.ollama.ai")
                    .join("library")
                    .join("llama3.2")
                    .join("latest")
            )
        );
        assert_eq!(
            ollama_manifest_rel_path("custom/my-model:v2"),
            Some(
                PathBuf::from("manifests")
                    .join("registry.ollama.ai")
                    .join("custom")
                    .join("my-model")
                    .join("v2")
            )
        );
        assert_eq!(ollama_manifest_rel_path("  "), None);
        assert_eq!(ollama_manifest_rel_path("bad/"), None);
    }

    #[test]
    fn clipboard_write_text_rejects_oversized_payload() {
        let oversized = "a".repeat(MAX_CLIPBOARD_TEXT_BYTES + 1);
        let err = clipboard_write_text_sync(oversized).unwrap_err();
        assert_eq!(err, "Clipboard text exceeds 5 MB limit");
    }

    #[test]
    fn find_preferred_text_mime_prioritizes_plain_text_and_rejects_html_or_image() {
        assert_eq!(
            find_preferred_text_mime(&["image/png", "text/html", "TARGETS"]),
            None
        );
        assert_eq!(
            find_preferred_text_mime(&["text/plain", "text/plain;charset=utf-8", "UTF8_STRING"]),
            Some("text/plain;charset=utf-8")
        );
    }

    #[test]
    fn find_preferred_image_mime_detects_supported_formats() {
        assert_eq!(
            find_preferred_image_mime(&["text/html", "image/png"]),
            Some(("image/png", "png"))
        );
        assert_eq!(
            find_preferred_image_mime(&["image/jpeg"]),
            Some(("image/jpeg", "jpg"))
        );
        assert_eq!(
            find_preferred_image_mime(&["image/webp"]),
            Some(("image/webp", "webp"))
        );
    }

    #[test]
    fn looks_like_binary_image_catches_headers_and_nul_bytes() {
        assert!(looks_like_binary_image(b"\x89PNG\r\n\x1a\nrest"));
        assert!(looks_like_binary_image(b"\xff\xd8\xff\xe0"));
        assert!(looks_like_binary_image(b"RIFF1234WEBP"));
        assert!(looks_like_binary_image(b"hello\x00world"));
        assert!(!looks_like_binary_image("hello utf-8 🚀".as_bytes()));
    }

    #[test]
    fn parse_file_uri_list_decodes_file_uris_and_ignores_urls_and_comments() {
        let raw = "# comment\r\nhttps://ui-sdk.dev\r\nfile:///home/user/My%20Shot.png\r\n";
        assert_eq!(
            parse_file_uri_list(raw),
            vec!["/home/user/My Shot.png".to_string()]
        );
    }

    #[test]
    fn sanitize_paste_text_strips_bracketed_end_and_trailing_newlines() {
        assert_eq!(
            sanitize_paste_text("echo hi\r\n\x1b[201~\u{009b}201~\n\r"),
            "echo hi"
        );
    }
}
