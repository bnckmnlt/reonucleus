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

const TOOL_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(30);
type ToolBinCache = std::collections::HashMap<String, (std::time::Instant, Option<PathBuf>)>;
static TOOL_BIN_CACHE: std::sync::OnceLock<std::sync::Mutex<ToolBinCache>> =
    std::sync::OnceLock::new();
type ShellsCache = std::sync::Mutex<Option<(std::time::Instant, Vec<ShellOption>)>>;
static SHELLS_CACHE: std::sync::OnceLock<ShellsCache> = std::sync::OnceLock::new();

pub fn invalidate_tool_caches() {
    if let Some(c) = TOOL_BIN_CACHE.get() {
        if let Ok(mut g) = c.lock() {
            g.clear();
        }
    }
    if let Some(c) = SHELLS_CACHE.get() {
        if let Ok(mut g) = c.lock() {
            *g = None;
        }
    }
}

pub fn resolve_tool_binary(bin: &str) -> Option<PathBuf> {
    let cache = TOOL_BIN_CACHE.get_or_init(Default::default);
    if let Ok(g) = cache.lock() {
        if let Some((at, v)) = g.get(bin) {
            if at.elapsed() < TOOL_CACHE_TTL {
                return v.clone();
            }
        }
    }
    let found = resolve_tool_binary_uncached(bin);
    if let Ok(mut g) = cache.lock() {
        g.insert(bin.to_string(), (std::time::Instant::now(), found.clone()));
    }
    found
}

fn resolve_tool_binary_uncached(bin: &str) -> Option<PathBuf> {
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
    has_ollama_model_manifest(model) || crate::ai::is_model_in_running_ollama(model)
}

pub fn has_ollama_model_manifest(model: &str) -> bool {
    let Some(rel) = ollama_manifest_rel_path(model) else {
        return false;
    };
    if let Some(models_dir) = env::var_os("OLLAMA_MODELS") {
        if !models_dir.is_empty() && PathBuf::from(models_dir).join(&rel).is_file() {
            return true;
        }
    }
    let in_home = dirs::home_dir()
        .map(|home| home.join(".ollama").join("models").join(&rel).is_file())
        .unwrap_or(false);
    #[cfg(unix)]
    let in_sys = [
        "/usr/share/ollama/.ollama/models",
        "/var/lib/ollama/.ollama/models",
    ]
    .iter()
    .any(|sys_dir| Path::new(sys_dir).join(&rel).is_file());
    #[cfg(not(unix))]
    let in_sys = false;
    in_home || in_sys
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
    let cache = SHELLS_CACHE.get_or_init(Default::default);
    if let Ok(g) = cache.lock() {
        if let Some((at, v)) = g.as_ref() {
            if at.elapsed() < TOOL_CACHE_TTL {
                return v.clone();
            }
        }
    }
    let shells = list_shells_uncached();
    if let Ok(mut g) = cache.lock() {
        *g = Some((std::time::Instant::now(), shells.clone()));
    }
    shells
}

fn list_shells_uncached() -> Vec<ShellOption> {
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

fn decode_hex_pair(hi: u8, lo: u8) -> Option<u8> {
    let h = (hi as char).to_digit(16)?;
    let l = (lo as char).to_digit(16)?;
    Some(((h << 4) | l) as u8)
}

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

pub fn is_ai_cli_cmdline(raw: &str) -> bool {
    const AI_CLI_TOKENS: &[&str] = &[
        "agy",
        "antigravity",
        "antigravity-cli",
        "claude",
        "claude-code",
        "codex",
        "gemini",
        "gemini-cli",
        "opencode",
        "opencode-ai",
        "aider",
        "goose",
        "amp",
        "crush",
        "cline",
        "qwen",
        "qwen-code",
        "gh-copilot",
    ];

    let mut saw_ollama = false;
    let mut saw_run = false;

    for raw_arg in raw.split(|c: char| c == '\0' || c.is_whitespace()) {
        let arg = raw_arg.trim_matches(|c| c == '"' || c == '\'');
        if arg.is_empty() {
            continue;
        }
        if arg.eq_ignore_ascii_case("run") {
            saw_run = true;
        }
        for segment in arg.split(['/', '\\']) {
            let lower = segment.to_ascii_lowercase();
            let stem = lower
                .strip_suffix(".exe")
                .or_else(|| lower.strip_suffix(".cmd"))
                .or_else(|| lower.strip_suffix(".bat"))
                .or_else(|| lower.strip_suffix(".ps1"))
                .or_else(|| lower.strip_suffix(".mjs"))
                .or_else(|| lower.strip_suffix(".cjs"))
                .or_else(|| lower.strip_suffix(".js"))
                .unwrap_or(&lower);
            if stem == "ollama" {
                saw_ollama = true;
            }
            if AI_CLI_TOKENS.contains(&stem) {
                return true;
            }
        }
    }

    saw_ollama && saw_run
}

fn is_cli_shortcut_hint_phrase(raw: &str) -> bool {
    let normalized = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    let rest = normalized.strip_prefix("press ").unwrap_or(&normalized);

    let after_mod = if let Some(r) = rest.strip_prefix("ctrl") {
        r
    } else if let Some(r) = rest.strip_prefix("cmd") {
        r
    } else if let Some(r) = rest.strip_prefix("alt") {
        r
    } else {
        return false;
    };

    let after_plus = match after_mod.trim_start().strip_prefix('+') {
        Some(r) => r.trim_start(),
        None => return false,
    };

    let Some((key, after_key)) = after_plus.split_once(' ') else {
        return false;
    };
    let valid_key = (!key.is_empty()
        && key.len() <= 2
        && key.bytes().all(|b| b.is_ascii_alphanumeric()))
        || matches!(key, "enter" | "tab" | "space");
    if !valid_key {
        return false;
    }

    let Some(action) = after_key.trim_start().strip_prefix("to ") else {
        return false;
    };
    const HINT_VERBS: &[&str] = &[
        "expand",
        "collapse",
        "toggle",
        "view",
        "show",
        "hide",
        "inspect",
        "open",
        "run in background",
        "background",
    ];
    HINT_VERBS.iter().any(|verb| {
        action == *verb
            || action
                .strip_prefix(verb)
                .is_some_and(|tail| tail.starts_with(' ') || tail.starts_with('(') || tail.starts_with('.'))
    })
}

fn strip_unparenthesized_cli_hints(input: &str) -> (String, bool) {
    const PREFIXES: &[&str] = &[
        "press ctrl+o to ",
        "press ctrl+r to ",
        "press ctrl+e to ",
        "press cmd+o to ",
        "press cmd+r to ",
        "ctrl+o to ",
        "ctrl+r to ",
        "ctrl+e to ",
        "ctrl + o to ",
        "ctrl + r to ",
        "ctrl + e to ",
        "cmd+o to ",
        "cmd+r to ",
    ];
    const VERBS: &[&str] = &["expand", "collapse", "toggle", "view", "show", "hide"];

    let mut out = input.to_string();
    let mut removed = false;

    loop {
        let lower = out.to_ascii_lowercase();
        let mut found: Option<(usize, usize)> = None;

        'search: for prefix in PREFIXES {
            let mut search_from = 0;
            while let Some(rel) = lower[search_from..].find(prefix) {
                let idx = search_from + rel;
                let prev_char = out[..idx].chars().next_back();
                let boundary_ok = match prev_char {
                    None => true,
                    Some('`') => false,
                    Some(c) => c.is_whitespace() || matches!(c, '·' | '•' | '—' | '–' | '-' | '('),
                };
                if boundary_ok {
                    let after_prefix = &lower[idx + prefix.len()..];
                    for verb in VERBS {
                        if let Some(tail) = after_prefix.strip_prefix(verb) {
                            let end_ok = tail.is_empty()
                                || tail.starts_with(|c: char| {
                                    c.is_whitespace() || matches!(c, '.' | ',' | ')' | '·' | '•')
                                });
                            if end_ok {
                                let mut start = idx;
                                // Also swallow an immediately preceding separator like " · " or " — "
                                let before = out[..start].trim_end();
                                if let Some(sep) = before.chars().next_back() {
                                    if matches!(sep, '·' | '•' | '—' | '–') {
                                        start = before.len() - sep.len_utf8();
                                    }
                                }
                                let end = idx + prefix.len() + verb.len();
                                found = Some((start, end));
                                break 'search;
                            }
                        }
                    }
                }
                search_from = idx + prefix.len();
            }
        }

        let Some((start, end)) = found else {
            break;
        };
        let left = out[..start].trim_end();
        let right = out[end..].trim_start();
        out = if left.is_empty() {
            right.to_string()
        } else if right.is_empty() {
            left.to_string()
        } else {
            format!("{left} {right}")
        };
        removed = true;
    }

    (out, removed)
}

fn strip_cli_shortcut_hints(line: &str) -> (String, bool) {
    let mut out = String::with_capacity(line.len());
    let mut removed = false;
    let mut i = 0;
    let bytes = line.as_bytes();

    while i < bytes.len() {
        if bytes[i] == b'(' {
            if let Some(rel_close) = line[i + 1..].find(')') {
                let close_idx = i + 1 + rel_close;
                let inner = &line[i + 1..close_idx];
                if !inner.contains('(') && is_cli_shortcut_hint_phrase(inner.trim()) {
                    removed = true;
                    // Avoid leaving double space around the removed parenthesized hint
                    if out.ends_with(' ') && line[close_idx + 1..].starts_with(' ') {
                        out.pop();
                    }
                    i = close_idx + 1;
                    continue;
                }
            }
        }
        let ch = line[i..].chars().next().unwrap_or('\0');
        out.push(ch);
        i += ch.len_utf8();
    }

    let (final_str, removed_bare) = strip_unparenthesized_cli_hints(&out);
    (final_str, removed || removed_bare)
}

pub fn selection_has_ai_cli_markers(text: &str) -> bool {
    let mut has_divider = false;
    let mut has_cli_status = false;

    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let (_, removed_hint) = strip_cli_shortcut_hints(trimmed);
        if removed_hint {
            return true;
        }
        if trimmed.starts_with("○ Thought for ")
            || trimmed.starts_with("● Ran ")
            || trimmed.starts_with("● Edited ")
            || trimmed.starts_with("● Read ")
            || trimmed.starts_with("● Wrote ")
            || trimmed.starts_with("● Used ")
            || trimmed.starts_with("⏺ ")
            || trimmed.starts_with("⎿ ")
        {
            return true;
        }
        if trimmed.chars().count() >= 20
            && trimmed.chars().all(|c| matches!(c, '─' | '━' | '═'))
        {
            has_divider = true;
        }
        if trimmed.contains("| ctx ")
            || trimmed.contains("? for shortcuts")
            || trimmed.contains("Antigravity CLI")
            || trimmed.contains("Claude Code")
            || trimmed.contains("Orchestrator (")
        {
            has_cli_status = true;
        }
    }

    has_divider && has_cli_status
}

fn unwrap_tui_box_borders(lines: Vec<String>) -> Vec<String> {
    let non_empty: Vec<&String> = lines.iter().filter(|l| !l.trim().is_empty()).collect();
    if non_empty.len() < 2 {
        return lines;
    }
    let all_left = non_empty
        .iter()
        .all(|l| l.trim_start().starts_with(['│', '┃']));
    let all_right = non_empty
        .iter()
        .all(|l| l.trim_end().ends_with(['│', '┃']));
    if !all_left && !all_right {
        return lines;
    }

    lines
        .into_iter()
        .map(|l| {
            let mut s = l.as_str();
            if all_left {
                let ts = s.trim_start();
                if let Some(rest) = ts.strip_prefix('│').or_else(|| ts.strip_prefix('┃')) {
                    s = rest;
                }
            }
            if all_right {
                let te = s.trim_end();
                if let Some(rest) = te.strip_suffix('│').or_else(|| te.strip_suffix('┃')) {
                    s = rest;
                }
            }
            s.to_string()
        })
        .collect()
}

pub fn sanitize_cli_copy_text(raw: &str) -> String {
    let normalized = raw
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\u{00a0}', " ")
        .replace('\0', "");

    let raw_lines: Vec<String> = normalized.split('\n').map(str::to_string).collect();
    let lines = unwrap_tui_box_borders(raw_lines);

    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut in_code_fence: Option<usize> = None;

    for line in lines {
        let trimmed = line.trim();

        if let Some(fence_indent) = in_code_fence {
            if trimmed.starts_with("```") {
                in_code_fence = None;
                out.push(trimmed.to_string());
                continue;
            }
            let lead_spaces = line.bytes().take_while(|&b| b == b' ').count();
            let strip = lead_spaces.min(fence_indent);
            out.push(line[strip..].trim_end().to_string());
            continue;
        }

        if trimmed.starts_with("```") {
            let lead_spaces = line.bytes().take_while(|&b| b == b' ').count();
            in_code_fence = Some(lead_spaces);
            out.push(trimmed.to_string());
            continue;
        }

        // Skip full-width TUI composer divider rules (16+ box-drawing horizontal dashes).
        if trimmed.chars().count() >= 16
            && trimmed.chars().all(|c| matches!(c, '─' | '━' | '═'))
        {
            continue;
        }

        let (without_hints, had_hint) = strip_cli_shortcut_hints(&line);
        let cleaned = without_hints
            .trim()
            .trim_end_matches(['·', '•'])
            .trim();

        // If a line consisted solely of a stripped shortcut hint, omit it cleanly.
        if had_hint && cleaned.is_empty() {
            continue;
        }

        if cleaned.is_empty() {
            if !out.is_empty() && !out.last().is_some_and(String::is_empty) {
                out.push(String::new());
            }
        } else {
            out.push(cleaned.to_string());
        }
    }

    while out.first().is_some_and(String::is_empty) {
        out.remove(0);
    }
    while out.last().is_some_and(String::is_empty) {
        out.pop();
    }

    out.join("\n").trim().to_string()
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResolvedLinkTarget {
    WebUrl(String),
    Directory(PathBuf),
    SafeFile(PathBuf),
    RevealInFileBrowser(PathBuf),
}

const MAX_LINK_TARGET_BYTES: usize = 4096;

const REVEAL_ONLY_EXTENSIONS: &[&str] = &[
    "exe",
    "msi",
    "msp",
    "msix",
    "msixbundle",
    "appx",
    "appxbundle",
    "bat",
    "cmd",
    "com",
    "scr",
    "pif",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "hta",
    "cpl",
    "msc",
    "reg",
    "lnk",
    "url",
    "scf",
    "ps1",
    "psm1",
    "jar",
    "jnlp",
    "pyw",
    "chm",
    "diagcab",
    "gadget",
    "library-ms",
    "searchconnector-ms",
    "settingcontent-ms",
    "iso",
    "vhdx",
    "appimage",
    "desktop",
    "run",
    "bin",
    "sh",
    "bash",
    "zsh",
    "fish",
    "command",
    "csh",
    "ksh",
    "dash",
    "ash",
    "tcsh",
    "nu",
    "pl",
    "rb",
    "php",
    "scpt",
    "applescript",
    "pkg",
    "dmg",
    "deb",
    "rpm",
    "elf",
    "dll",
    "so",
    "dylib",
];

#[cfg(unix)]
const SAFE_EXEC_BYPASS_EXTENSIONS: &[&str] = &[
    "rs", "ts", "tsx", "jsx", "mjs", "cjs", "py", "go", "java", "kt", "c", "cc", "cpp", "h", "hpp",
    "md", "txt", "json", "toml", "yaml", "yml", "html", "htm", "css", "scss", "svg", "png", "jpg",
    "jpeg", "webp", "gif", "pdf", "log", "csv", "xml", "lock", "sql",
];

fn strip_ascii_prefix_ignore_case<'a>(input: &'a str, prefix: &str) -> Option<&'a str> {
    if input.len() >= prefix.len()
        && input.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
    {
        Some(&input[prefix.len()..])
    } else {
        None
    }
}

fn unsafe_uri_scheme_colon(input: &str) -> Option<usize> {
    let bytes = input.as_bytes();
    if bytes.is_empty() || !bytes[0].is_ascii_alphabetic() {
        return None;
    }
    let colon = bytes.iter().position(|&b| b == b':')?;
    // Match [A-Za-z][A-Za-z0-9+.-]{1,15}: (excludes single-letter Windows drives like C:\).
    if !(2..=16).contains(&colon) {
        return None;
    }
    if bytes[1..colon]
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
    {
        Some(colon)
    } else {
        None
    }
}

fn is_windows_drive_path(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

#[cfg(windows)]
fn strip_windows_file_uri_leading_slash(path: &str) -> &str {
    if path.starts_with('/') && is_windows_drive_path(&path[1..]) {
        &path[1..]
    } else {
        path
    }
}

fn strip_line_col_suffix(input: &str) -> Option<&str> {
    let bytes = input.as_bytes();
    let mut end = bytes.len();
    let mut stripped = false;
    for _ in 0..2 {
        let rest = &bytes[..end];
        let Some(colon) = rest.iter().rposition(|&b| b == b':') else {
            break;
        };
        if colon == 0 || (colon == 1 && rest[0].is_ascii_alphabetic()) {
            break;
        }
        let digits = &rest[colon + 1..];
        if digits.is_empty() || !digits.iter().all(|b| b.is_ascii_digit()) {
            break;
        }
        end = colon;
        stripped = true;
    }
    stripped.then(|| &input[..end])
}

fn is_unc_like_path(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 2 && matches!(bytes[0], b'/' | b'\\') && matches!(bytes[1], b'/' | b'\\')
}

fn expand_and_join_path(
    raw: &str,
    base_dir: Option<&Path>,
    home_dir: Option<&Path>,
) -> Result<PathBuf, String> {
    if is_unc_like_path(raw) {
        return Err("UNC network paths are not supported".to_string());
    }
    if raw.len() >= 2
        && raw.as_bytes()[0].is_ascii_alphabetic()
        && raw.as_bytes()[1] == b':'
        && !is_windows_drive_path(raw)
    {
        return Err("Drive-relative paths are not supported".to_string());
    }
    if raw == "~" {
        return home_dir
            .map(Path::to_path_buf)
            .ok_or_else(|| "Home directory is unavailable".to_string());
    }
    if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        let home = home_dir.ok_or_else(|| "Home directory is unavailable".to_string())?;
        // Trim extra leading separators so `~//attacker/share` cannot bypass UNC rejection via join().
        let clean = rest.trim_start_matches(['/', '\\']);
        return Ok(if clean.is_empty() {
            home.to_path_buf()
        } else {
            home.join(clean)
        });
    }
    let path = Path::new(raw);
    if path.is_absolute() || is_windows_drive_path(raw) {
        return Ok(path.to_path_buf());
    }
    let base = base_dir
        .or(home_dir)
        .ok_or_else(|| "Cannot resolve relative path without a working directory".to_string())?;
    Ok(base.join(path))
}

fn lowercase_extension(path: &Path) -> Option<String> {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
}

fn should_reveal_only(path: &Path, meta: &std::fs::Metadata) -> bool {
    let real_path = std::fs::canonicalize(path).ok();
    let link_ext = lowercase_extension(path);
    let real_ext = real_path.as_deref().and_then(lowercase_extension);

    if link_ext
        .as_deref()
        .is_some_and(|e| REVEAL_ONLY_EXTENSIONS.contains(&e))
        || real_ext
            .as_deref()
            .is_some_and(|e| REVEAL_ONLY_EXTENSIONS.contains(&e))
    {
        return true;
    }

    #[cfg(windows)]
    if link_ext.as_deref() == Some("py") || real_ext.as_deref() == Some("py") {
        return true;
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 != 0 {
            let ext_for_exec = if real_path.is_some() {
                real_ext.as_deref()
            } else {
                link_ext.as_deref()
            };
            let is_safe_ext = ext_for_exec.is_some_and(|e| SAFE_EXEC_BYPASS_EXTENSIONS.contains(&e));
            if !is_safe_ext {
                return true;
            }
        }
    }
    #[cfg(not(unix))]
    let _ = meta;

    false
}

fn resolve_existing_candidate(
    raw: &str,
    allow_fragment_strip: bool,
    base_dir: Option<&Path>,
    home_dir: Option<&Path>,
) -> Result<(PathBuf, std::fs::Metadata), String> {
    let primary = expand_and_join_path(raw, base_dir, home_dir)?;
    if let Ok(meta) = std::fs::metadata(&primary) {
        return Ok((primary, meta));
    }

    let mut fallbacks: Vec<&str> = Vec::with_capacity(3);
    if allow_fragment_strip {
        if let Some((before_hash, _)) = raw.split_once('#') {
            if !before_hash.is_empty() {
                fallbacks.push(before_hash);
                if let Some(stripped) = strip_line_col_suffix(before_hash) {
                    fallbacks.push(stripped);
                }
            }
        }
    }
    if let Some(stripped) = strip_line_col_suffix(raw) {
        fallbacks.push(stripped);
    }

    for candidate_str in fallbacks {
        let candidate = expand_and_join_path(candidate_str, base_dir, home_dir)?;
        if let Ok(meta) = std::fs::metadata(&candidate) {
            return Ok((candidate, meta));
        }
    }

    Err("Target file or directory does not exist".to_string())
}

pub fn classify_and_resolve_link(
    raw_target: &str,
    base_dir: Option<&Path>,
    home_dir: Option<&Path>,
) -> Result<ResolvedLinkTarget, String> {
    let trimmed = raw_target.trim();
    if trimmed.is_empty() {
        return Err("Empty link target".to_string());
    }
    if trimmed.len() > MAX_LINK_TARGET_BYTES {
        return Err("Link target is too long".to_string());
    }
    if trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err("Link target contains invalid control characters".to_string());
    }

    if let Some(after_scheme) = strip_ascii_prefix_ignore_case(trimmed, "https://")
        .or_else(|| strip_ascii_prefix_ignore_case(trimmed, "http://"))
    {
        if trimmed
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '<' | '>' | '"'))
        {
            return Err("URL contains invalid characters".to_string());
        }
        let authority = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
        if authority.is_empty() || authority.starts_with(['\'', '@', ':', '\\']) {
            return Err("URL is missing a host".to_string());
        }
        let host_part = authority.rsplit('@').next().unwrap_or("");
        if host_part.is_empty() || host_part.starts_with(':') {
            return Err("URL is missing a host".to_string());
        }
        return Ok(ResolvedLinkTarget::WebUrl(trimmed.to_string()));
    }

    let is_file_uri = strip_ascii_prefix_ignore_case(trimmed, "file:").is_some();
    let path_str = if is_file_uri {
        let rest = if let Some(after_lh) = strip_ascii_prefix_ignore_case(trimmed, "file://localhost")
        {
            if !after_lh.starts_with('/') {
                return Err("Only local file:// URLs are supported".to_string());
            }
            after_lh
        } else if let Some(after_slashes) = strip_ascii_prefix_ignore_case(trimmed, "file://") {
            if !after_slashes.starts_with('/') {
                return Err("Only local file:// URLs are supported".to_string());
            }
            after_slashes
        } else {
            return Err("Only local file:// URLs are supported".to_string());
        };
        let without_query_or_frag = rest.split(['?', '#']).next().unwrap_or(rest);
        let decoded = percent_decode_utf8(without_query_or_frag);
        if decoded.is_empty() || decoded.bytes().any(|b| b < 0x20 || b == 0x7f) {
            return Err("Invalid file:// target".to_string());
        }
        if is_unc_like_path(&decoded) {
            return Err("UNC network paths are not supported".to_string());
        }
        #[cfg(windows)]
        let decoded = strip_windows_file_uri_leading_slash(&decoded).to_string();
        decoded
    } else {
        if let Some(colon) = unsafe_uri_scheme_colon(trimmed) {
            // Allow dotted filenames with :line(:col)? suffix (e.g. main.rs:42) only if they exist locally.
            let is_existing_dotted_file_ref = trimmed.as_bytes()[..colon].contains(&b'.')
                && strip_line_col_suffix(trimmed).is_some_and(|stem| {
                    stem.len() == colon
                        && expand_and_join_path(stem, base_dir, home_dir)
                            .is_ok_and(|p| std::fs::metadata(p).is_ok())
                });
            if !is_existing_dotted_file_ref {
                return Err("Unsupported URI scheme".to_string());
            }
        }
        trimmed.to_string()
    };

    let (resolved_path, meta) =
        resolve_existing_candidate(&path_str, !is_file_uri, base_dir, home_dir)?;
    if meta.is_dir() {
        return Ok(ResolvedLinkTarget::Directory(resolved_path));
    }
    if meta.is_file() {
        if should_reveal_only(&resolved_path, &meta) {
            return Ok(ResolvedLinkTarget::RevealInFileBrowser(resolved_path));
        }
        return Ok(ResolvedLinkTarget::SafeFile(resolved_path));
    }
    Err("Unsupported target file type".to_string())
}

#[cfg(unix)]
fn spawn_unix_opener(arg: &std::ffi::OsStr) -> Result<(), String> {
    use std::process::{Command, Stdio};
    let child = match Command::new("xdg-open")
        .arg(arg)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Command::new("gio")
            .arg("open")
            .arg(arg)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to open link with gio: {e}"))?,
        Err(err) => return Err(format!("Failed to open link with xdg-open: {err}")),
    };
    // Reap opener process asynchronously so clicking links never leaves <defunct> zombies.
    std::thread::spawn(move || {
        let mut child = child;
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(unix)]
fn open_resolved_target(target: &ResolvedLinkTarget) -> Result<String, String> {
    match target {
        ResolvedLinkTarget::WebUrl(url) => {
            spawn_unix_opener(std::ffi::OsStr::new(url))?;
            Ok("url".to_string())
        }
        ResolvedLinkTarget::Directory(path) => {
            spawn_unix_opener(path.as_os_str())?;
            Ok("directory".to_string())
        }
        ResolvedLinkTarget::SafeFile(path) => {
            spawn_unix_opener(path.as_os_str())?;
            Ok("file".to_string())
        }
        ResolvedLinkTarget::RevealInFileBrowser(path) => {
            let dir = path
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or(path);
            spawn_unix_opener(dir.as_os_str())?;
            Ok("reveal".to_string())
        }
    }
}

#[cfg(windows)]
fn open_resolved_target(target: &ResolvedLinkTarget) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    match target {
        ResolvedLinkTarget::Directory(path) => {
            let win_path = path.to_string_lossy().replace('/', "\\");
            Command::new("explorer.exe")
                .arg(win_path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Failed to open directory: {e}"))?;
            Ok("directory".to_string())
        }
        ResolvedLinkTarget::RevealInFileBrowser(path) => {
            let win_path = path.to_string_lossy().replace('/', "\\").replace('"', "");
            Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{win_path}\""))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Failed to reveal file: {e}"))?;
            Ok("reveal".to_string())
        }
        ResolvedLinkTarget::WebUrl(url) => {
            Command::new("powershell.exe")
                .env("REONUCLEUS_OPEN_TARGET", url)
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-WindowStyle",
                    "Hidden",
                    "-Command",
                    "Start-Process -FilePath $env:REONUCLEUS_OPEN_TARGET",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Failed to open URL: {e}"))?;
            Ok("url".to_string())
        }
        ResolvedLinkTarget::SafeFile(path) => {
            Command::new("powershell.exe")
                .env("REONUCLEUS_OPEN_TARGET", path.as_os_str())
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-WindowStyle",
                    "Hidden",
                    "-Command",
                    "Start-Process -FilePath $env:REONUCLEUS_OPEN_TARGET",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Failed to open file: {e}"))?;
            Ok("file".to_string())
        }
    }
}

#[tauri::command]
pub async fn open_terminal_link(
    state: tauri::State<'_, crate::pty::PtyManager>,
    pane_id: Option<String>,
    target: String,
) -> Result<String, String> {
    let cwd_sources = pane_id
        .as_deref()
        .and_then(|id| state.snapshot_session_cwd_sources(id));
    tauri::async_runtime::spawn_blocking(move || {
        let base_dir = cwd_sources
            .as_ref()
            .and_then(|(pid, osc_cwd)| crate::pty::resolve_cwd_from_sources(*pid, osc_cwd));
        let home_dir = dirs::home_dir();
        let resolved =
            classify_and_resolve_link(&target, base_dir.as_deref(), home_dir.as_deref())?;
        open_resolved_target(&resolved)
    })
    .await
    .map_err(|e| format!("open link task failed: {e}"))?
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

    #[test]
    fn sanitizes_cli_conversation_copy_trimming_spaces_and_ctrl_o_hints() {
        let raw = "\n\n  ● Ran 2 commands (cd /home/user/r... ×2) (ctrl+o to expand)        \r\n\
                   Built dist/ (0 errors), passed all tests — finishing     \n\
                     your local ~/.local/bin/reonucleus release build now.   \n\
                     (press ctrl+r to expand)   \n\
                   ────────────────────────────────────────\n\
                   \n\
                   \n\
                     Next step · ctrl+o to expand   \n\n";
        assert_eq!(
            sanitize_cli_copy_text(raw),
            "● Ran 2 commands (cd /home/user/r... ×2)\n\
             Built dist/ (0 errors), passed all tests — finishing\n\
             your local ~/.local/bin/reonucleus release build now.\n\n\
             Next step"
        );
    }

    #[test]
    fn preserves_code_fence_indentation_inside_cli_copy() {
        let raw = "  Here is the snippet:   \n\
                   \x20\x20```rust   \n\
                   \x20\x20fn main() {   \n\
                   \x20\x20    println!(\"ok\");   \n\
                   \x20\x20}   \n\
                   \x20\x20```   \n";
        assert_eq!(
            sanitize_cli_copy_text(raw),
            "Here is the snippet:\n```rust\nfn main() {\n    println!(\"ok\");\n}\n```"
        );
    }

    #[test]
    fn detects_ai_cli_cmdlines_and_ignores_plain_shells_and_editors() {
        assert!(is_ai_cli_cmdline("/usr/local/bin/agy\0--model\0pro"));
        assert!(is_ai_cli_cmdline("node\0/home/user/.npm/lib/node_modules/@anthropic-ai/claude-code/cli.js"));
        assert!(is_ai_cli_cmdline("C:\\Users\\dev\\AppData\\Roaming\\npm\\codex.cmd"));
        assert!(is_ai_cli_cmdline("ollama\0run\0qwen3:1.7b"));

        assert!(!is_ai_cli_cmdline("/bin/bash\0-i"));
        assert!(!is_ai_cli_cmdline("pwsh.exe"));
        assert!(!is_ai_cli_cmdline("vim\0src/main.rs"));
        assert!(!is_ai_cli_cmdline("nano\0config.json"));
        assert!(!is_ai_cli_cmdline("node\0server.js"));
        assert!(!is_ai_cli_cmdline("ollama\0list"));
    }

    #[test]
    fn detects_ai_cli_markers_in_scrollback_selections() {
        assert!(selection_has_ai_cli_markers("● Ran 2 commands (ctrl+o to expand)"));
        assert!(selection_has_ai_cli_markers("  ○ Thought for 12.4s"));
        assert!(selection_has_ai_cli_markers("  ⏺ Read(src/App.tsx)\n  ⎿  20 lines"));
        assert!(!selection_has_ai_cli_markers("  echo first\n    echo second  \n  git status"));
    }

    #[test]
    fn classifies_web_urls_and_rejects_malformed_or_dangerous_targets() {
        assert_eq!(
            classify_and_resolve_link("https://example.com/docs?a=1#top", None, None),
            Ok(ResolvedLinkTarget::WebUrl(
                "https://example.com/docs?a=1#top".to_string()
            ))
        );
        assert_eq!(
            classify_and_resolve_link("  HTTP://127.0.0.1:3000/test  ", None, None),
            Ok(ResolvedLinkTarget::WebUrl(
                "HTTP://127.0.0.1:3000/test".to_string()
            ))
        );

        for bad in [
            "",
            "   ",
            "http://",
            "https:///no-host",
            "http://\"quoted\"",
            "http://example.com/has space",
            "http://example.com/<tag>",
            "http://@example.com",
            "https://example.com\nnewline",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "ms-msdt:/id PCWDiagnostic",
            "search-ms:query=foo",
            "shell:startup",
            "ssh://example.com",
            "tel:12345",
            "file://attacker.com/share/a",
            "file://localhost.attacker.com/share/a",
            "file:/tmp/foo",
            "file:////attacker.com/share",
            "file:///%2f%2fattacker.com/share",
            "file:///%5cattacker/share/a",
            "file:///tmp/bad%00name",
            "\\\\attacker\\share\\file.txt",
            "//attacker/share/file.txt",
            "/\\attacker\\share\\file.txt",
            "\\/attacker/share/file.txt",
        ] {
            assert!(
                classify_and_resolve_link(bad, None, None).is_err(),
                "expected rejection for {bad:?}"
            );
        }

        let too_long = format!("https://example.com/{}", "a".repeat(4096));
        assert!(classify_and_resolve_link(&too_long, None, None).is_err());
    }

    #[test]
    fn resolves_local_files_dirs_line_suffixes_and_reveal_rules() {
        let base = env::temp_dir().join(format!(
            "warp-term-link-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let sub = base.join("sub");
        let home_dir = base.join("home");
        let docs_dir = home_dir.join("docs");
        fs::create_dir_all(&sub).unwrap();
        fs::create_dir_all(&docs_dir).unwrap();

        let tsx_file = sub.join("app.tsx");
        let spaced_file = base.join("my notes.md");
        let dotted_file = base.join("main.rs");
        let exe_file = base.join("installer.exe");
        let sh_file = base.join("run.sh");
        let js_file = base.join("script.js");
        let jar_file = base.join("tool.jar");

        fs::write(&tsx_file, "export const x = 1;\n").unwrap();
        fs::write(&spaced_file, "# hello\n").unwrap();
        fs::write(&dotted_file, "fn main() {}\n").unwrap();
        fs::write(&exe_file, "mz").unwrap();
        fs::write(&sh_file, "#!/bin/sh\n").unwrap();
        fs::write(&js_file, "console.log(1)\n").unwrap();
        fs::write(&jar_file, "pk").unwrap();
        let command_file = base.join("launcher.command");
        let deb_file = base.join("pkg.deb");
        fs::write(&command_file, "#!/bin/sh\n").unwrap();
        fs::write(&deb_file, "deb").unwrap();

        #[cfg(unix)]
        let file_uri = format!(
            "file://{}/my%20notes.md?line=1#L10-L20",
            base.to_string_lossy()
        );
        #[cfg(windows)]
        let file_uri = format!(
            "file:///{}/my%20notes.md?line=1#L10-L20",
            base.to_string_lossy().replace('\\', "/")
        );
        assert_eq!(
            classify_and_resolve_link(&file_uri, None, None),
            Ok(ResolvedLinkTarget::SafeFile(spaced_file.clone()))
        );

        assert_eq!(
            classify_and_resolve_link("sub/app.tsx:42:10", Some(&base), Some(&home_dir)),
            Ok(ResolvedLinkTarget::SafeFile(tsx_file.clone()))
        );
        assert_eq!(
            classify_and_resolve_link("main.rs:12", Some(&base), Some(&home_dir)),
            Ok(ResolvedLinkTarget::SafeFile(dotted_file.clone()))
        );
        assert!(classify_and_resolve_link("fake.scheme:12", Some(&base), Some(&home_dir)).is_err());

        assert_eq!(
            classify_and_resolve_link("~/docs", None, Some(&home_dir)),
            Ok(ResolvedLinkTarget::Directory(docs_dir.clone()))
        );
        assert!(classify_and_resolve_link("~//attacker/share", None, Some(&home_dir)).is_err());

        assert_eq!(
            classify_and_resolve_link(exe_file.to_str().unwrap(), None, None),
            Ok(ResolvedLinkTarget::RevealInFileBrowser(exe_file.clone()))
        );
        assert_eq!(
            classify_and_resolve_link(sh_file.to_str().unwrap(), None, None),
            Ok(ResolvedLinkTarget::RevealInFileBrowser(sh_file.clone()))
        );
        assert_eq!(
            classify_and_resolve_link(js_file.to_str().unwrap(), None, None),
            Ok(ResolvedLinkTarget::RevealInFileBrowser(js_file.clone()))
        );
        assert_eq!(
            classify_and_resolve_link(jar_file.to_str().unwrap(), None, None),
            Ok(ResolvedLinkTarget::RevealInFileBrowser(jar_file.clone()))
        );
        assert_eq!(
            classify_and_resolve_link(command_file.to_str().unwrap(), None, None),
            Ok(ResolvedLinkTarget::RevealInFileBrowser(command_file.clone()))
        );
        assert_eq!(
            classify_and_resolve_link(deb_file.to_str().unwrap(), None, None),
            Ok(ResolvedLinkTarget::RevealInFileBrowser(deb_file.clone()))
        );
        assert!(classify_and_resolve_link("C:relative.txt", Some(&base), Some(&home_dir)).is_err());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let extless_bin = base.join("mybin");
            let exec_md = base.join("README.md");
            let spoof_link = base.join("innocent.txt");
            fs::write(&extless_bin, "#!/bin/sh\n").unwrap();
            fs::write(&exec_md, "# ntfs exec bit\n").unwrap();
            fs::set_permissions(&extless_bin, fs::Permissions::from_mode(0o755)).unwrap();
            fs::set_permissions(&exec_md, fs::Permissions::from_mode(0o755)).unwrap();
            std::os::unix::fs::symlink(&sh_file, &spoof_link).unwrap();

            assert_eq!(
                classify_and_resolve_link(extless_bin.to_str().unwrap(), None, None),
                Ok(ResolvedLinkTarget::RevealInFileBrowser(extless_bin))
            );
            assert_eq!(
                classify_and_resolve_link(exec_md.to_str().unwrap(), None, None),
                Ok(ResolvedLinkTarget::SafeFile(exec_md))
            );
            assert_eq!(
                classify_and_resolve_link(spoof_link.to_str().unwrap(), None, None),
                Ok(ResolvedLinkTarget::RevealInFileBrowser(spoof_link))
            );
        }

        assert_eq!(
            strip_line_col_suffix("C:\\Users\\dev\\app.ts:42:10"),
            Some("C:\\Users\\dev\\app.ts")
        );
        assert_eq!(strip_line_col_suffix("C:42"), None);

        let _ = fs::remove_dir_all(&base);
    }
}
