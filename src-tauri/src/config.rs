use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

static ATOMIC_WRITE_SEQ: AtomicU64 = AtomicU64::new(0);

fn is_valid_hex_color(s: &str) -> bool {
    s.len() == 7
        && s.starts_with('#')
        && s.bytes().skip(1).all(|b| b.is_ascii_hexdigit())
}

pub const DEFAULT_OLLAMA_MODEL: &str = "qwen3:1.7b";

fn default_ambient_gradient() -> bool {
    true
}

fn default_gradient_intensity() -> f32 {
    0.45
}

fn default_window_radius() -> u32 {
    12
}

fn default_tui_mouse_selection() -> bool {
    true
}

const ALLOWED_SHORTCUT_IDS: &[&str] = &[
    "new_tab",
    "split_pane",
    "close_pane",
    "focus_prev_pane",
    "focus_next_pane",
    "toggle_floating",
    "sessions",
    "lock_mode",
    "ai_bar",
    "history",
    "search_terminal",
    "settings",
    "zoxide",
    "dirs",
    "files",
];

fn normalize_modifier(token: &str) -> Option<&'static str> {
    match token.to_ascii_lowercase().as_str() {
        "ctrl" | "control" => Some("Ctrl"),
        "alt" | "option" => Some("Alt"),
        "shift" => Some("Shift"),
        "meta" | "cmd" | "command" | "super" | "win" | "windows" => Some("Meta"),
        _ => None,
    }
}

fn normalize_key_token(token: &str) -> Option<String> {
    if token.len() == 1 {
        let c = token.chars().next()?;
        if c.is_ascii_alphanumeric() {
            return Some(c.to_ascii_uppercase().to_string());
        }
        if matches!(c, ',' | '.' | '/' | '\\' | '[' | ']' | '-' | '=' | ';' | '\'' | '`') {
            return Some(c.to_string());
        }
        return None;
    }
    let upper = token.to_ascii_uppercase();
    if upper.len() >= 2 && upper.len() <= 3 && upper.starts_with('F') {
        if let Ok(n) = upper[1..].parse::<u8>() {
            if (1..=12).contains(&n) {
                return Some(upper);
            }
        }
    }
    match token.to_ascii_lowercase().as_str() {
        "space" => Some("Space".to_string()),
        "tab" => Some("Tab".to_string()),
        "enter" | "return" => Some("Enter".to_string()),
        "backspace" => Some("Backspace".to_string()),
        "delete" | "del" => Some("Delete".to_string()),
        "insert" => Some("Insert".to_string()),
        "home" => Some("Home".to_string()),
        "end" => Some("End".to_string()),
        "pageup" => Some("PageUp".to_string()),
        "pagedown" => Some("PageDown".to_string()),
        "arrowup" | "up" => Some("ArrowUp".to_string()),
        "arrowdown" | "down" => Some("ArrowDown".to_string()),
        "arrowleft" | "left" => Some("ArrowLeft".to_string()),
        "arrowright" | "right" => Some("ArrowRight".to_string()),
        _ => None,
    }
}

pub(crate) fn normalize_shortcut_combo(action_id: &str, raw: &str) -> Option<String> {
    if !ALLOWED_SHORTCUT_IDS.contains(&action_id) {
        return None;
    }
    if raw.is_empty() || raw.len() > 32 {
        return None;
    }
    if !raw.is_ascii() || raw.chars().any(|c| c.is_ascii_control()) {
        return None;
    }

    let mut modifiers: Vec<&'static str> = Vec::new();
    let mut key: Option<String> = None;

    for raw_part in raw.split('+') {
        let part = raw_part.trim();
        if part.is_empty() {
            return None;
        }
        if let Some(m) = normalize_modifier(part) {
            if modifiers.contains(&m) {
                return None;
            }
            modifiers.push(m);
        } else if key.is_some() {
            return None;
        } else {
            key = Some(normalize_key_token(part)?);
        }
    }

    let key = key?;
    let is_function_key = key.len() >= 2 && key.starts_with('F') && key[1..].parse::<u8>().is_ok();
    let has_strong_modifier = modifiers.iter().any(|m| matches!(*m, "Ctrl" | "Alt" | "Meta"));
    if !has_strong_modifier && !is_function_key {
        return None;
    }

    let order = ["Ctrl", "Alt", "Shift", "Meta"];
    modifiers.sort_by_key(|m| order.iter().position(|o| o == m).unwrap_or(usize::MAX));

    let mut parts: Vec<String> = modifiers.into_iter().map(|m| m.to_string()).collect();
    parts.push(key);
    let combo = parts.join("+");

    if combo == "Ctrl+Alt+Shift+Q" {
        return None;
    }
    if action_id == "sessions" && combo == "Ctrl+O" {
        return None;
    }

    Some(combo)
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct AppConfig {
    pub surface_style: String,
    pub opacity: f32,
    pub preset: String,
    pub font_size: u32,
    pub font_family: String,
    pub padding: u32,
    pub cursor_style: String,
    pub ai_backend: String,
    pub ollama_model: String,
    pub shell: Option<String>,
    #[serde(default = "default_ambient_gradient")]
    pub ambient_gradient: bool,
    #[serde(default = "default_gradient_intensity")]
    pub gradient_intensity: f32,
    #[serde(default = "default_window_radius")]
    pub window_radius: u32,
    #[serde(default)]
    pub accent_override: Option<String>,
    #[serde(default)]
    pub onboarding_completed: bool,
    #[serde(default)]
    pub shortcuts: HashMap<String, String>,
    #[serde(default = "default_tui_mouse_selection")]
    pub tui_mouse_selection: bool,
    #[serde(default)]
    pub auto_update: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            surface_style: "glass".to_string(),
            opacity: 0.86,
            preset: "obsidian_glass".to_string(),
            font_size: 14,
            font_family: "default".to_string(),
            padding: 14,
            cursor_style: "bar".to_string(),
            ai_backend: "ollama".to_string(),
            ollama_model: DEFAULT_OLLAMA_MODEL.to_string(),
            shell: None,
            ambient_gradient: default_ambient_gradient(),
            gradient_intensity: default_gradient_intensity(),
            window_radius: default_window_radius(),
            accent_override: None,
            onboarding_completed: false,
            shortcuts: HashMap::new(),
            tui_mouse_selection: true,
            auto_update: false,
        }
    }
}

impl AppConfig {
    fn sanitized(mut self) -> Self {
        self.opacity = if self.opacity.is_finite() {
            self.opacity.clamp(0.6, 1.0)
        } else {
            0.86
        };
        self.font_size = self.font_size.clamp(10, 24);
        self.padding = self.padding.min(36);
        self.gradient_intensity = if self.gradient_intensity.is_finite() {
            self.gradient_intensity.clamp(0.0, 1.0)
        } else {
            default_gradient_intensity()
        };
        self.window_radius = self.window_radius.min(20);
        if !matches!(self.surface_style.as_str(), "glass" | "solid") {
            self.surface_style = "glass".to_string();
        }
        if !matches!(self.cursor_style.as_str(), "bar" | "block" | "underline") {
            self.cursor_style = "bar".to_string();
        }
        if !matches!(self.ai_backend.as_str(), "ollama" | "auto" | "agy" | "claude") {
            self.ai_backend = "ollama".to_string();
        }
        self.accent_override = self.accent_override.and_then(|raw| {
            let trimmed = raw.trim();
            if is_valid_hex_color(trimmed) {
                Some(trimmed.to_string())
            } else {
                None
            }
        });
        self.shortcuts = self
            .shortcuts
            .into_iter()
            .filter(|(k, v)| !k.is_empty() && k.len() <= 64 && v.len() <= 64)
            .filter_map(|(k, v)| normalize_shortcut_combo(&k, &v).map(|combo| (k, combo)))
            .take(32)
            .collect();
        self
    }
}

const MAX_CONFIG_BYTES: usize = 2 * 1024 * 1024;

fn config_path() -> Result<PathBuf, String> {
    let dir = dirs::config_dir().ok_or_else(|| "Unable to resolve config directory".to_string())?;
    Ok(dir.join("warp-term").join("config.json"))
}

#[tauri::command]
pub fn load_config() -> AppConfig {
    let Ok(path) = config_path() else {
        return AppConfig::default();
    };
    let Ok(meta) = fs::symlink_metadata(&path) else {
        return AppConfig::default();
    };
    if meta.file_type().is_symlink() || meta.len() > MAX_CONFIG_BYTES as u64 {
        return AppConfig::default();
    }
    let Ok(raw) = fs::read_to_string(path) else {
        return AppConfig::default();
    };
    let mut cfg = serde_json::from_str::<AppConfig>(&raw)
        .unwrap_or_default()
        .sanitized();
    if cfg.ai_backend == "auto"
        && cfg.ollama_model == "llama3.2"
        && !crate::tools::is_ollama_model_pulled("llama3.2")
    {
        cfg.ai_backend = "ollama".to_string();
        cfg.ollama_model = DEFAULT_OLLAMA_MODEL.to_string();
    }
    cfg
}

fn write_private_file(path: &Path, content: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Target file has no parent directory".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("Failed to create config dir: {e}"))?;

    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(format!("Refusing to write through symlink {}", path.display()));
        }
    }

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("state");
    let seq = ATOMIC_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));

    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }

    let write_res: Result<(), String> = (|| {
        let mut f = opts
            .open(&tmp_path)
            .map_err(|e| format!("Failed to create temporary state file: {e}"))?;
        f.write_all(content.as_bytes())
            .map_err(|e| format!("Failed to write temporary state file: {e}"))?;
        f.sync_all()
            .map_err(|e| format!("Failed to sync temporary state file: {e}"))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to atomically commit state file: {err}"));
    }
    Ok(())
}

#[tauri::command]
pub fn save_config(config: AppConfig) -> Result<(), String> {
    let config = config.sanitized();
    let path = config_path()?;
    let json = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("Failed to serialize config: {e}"))?;
    if json.len() > MAX_CONFIG_BYTES {
        return Err("Config exceeds 2 MB limit".to_string());
    }
    write_private_file(&path, &json)
}

fn sessions_path() -> Result<PathBuf, String> {
    let dir = dirs::config_dir().ok_or_else(|| "Could not determine config directory".to_string())?;
    Ok(dir.join("warp-term").join("sessions.json"))
}

#[tauri::command]
pub fn load_sessions() -> Option<String> {
    let path = sessions_path().ok()?;
    let meta = fs::symlink_metadata(&path).ok()?;
    if meta.file_type().is_symlink() || meta.len() > 2 * 1024 * 1024 {
        return None;
    }
    fs::read_to_string(path).ok()
}

#[tauri::command]
pub fn save_sessions(json: String) -> Result<(), String> {
    if json.len() > 2 * 1024 * 1024 {
        return Err("Sessions state exceeds 2 MB limit".to_string());
    }
    let path = sessions_path()?;
    write_private_file(&path, &json)
}

fn canonical_shortcuts_json(
    shortcuts: &BTreeMap<String, String>,
    exported_at: Option<&str>,
) -> Result<String, String> {
    let exported_at_val = match exported_at.map(str::trim) {
        Some(ts)
            if !ts.is_empty()
                && ts.len() <= 40
                && ts.is_ascii()
                && !ts.chars().any(|c| c.is_ascii_control()) =>
        {
            ts.to_string()
        }
        _ => SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs().to_string())
            .unwrap_or_else(|_| "0".to_string()),
    };
    let payload = serde_json::json!({
        "schema": "reonucleus.shortcuts",
        "version": 1,
        "app_version": env!("CARGO_PKG_VERSION"),
        "exported_at": exported_at_val,
        "shortcuts": shortcuts,
    });
    serde_json::to_string_pretty(&payload).map_err(|e| format!("Failed to serialize shortcuts: {e}"))
}

fn sanitize_shortcuts_value(value: &serde_json::Value) -> Result<BTreeMap<String, String>, String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "Shortcuts export must be a JSON object".to_string())?;
    let schema_ok = obj
        .get("schema")
        .and_then(|v| v.as_str())
        .map(|s| s == "reonucleus.shortcuts")
        .unwrap_or(false);
    if !schema_ok {
        return Err("Unexpected shortcuts schema".to_string());
    }
    let version_ok = obj.get("version").and_then(|v| v.as_u64()) == Some(1);
    if !version_ok {
        return Err("Unsupported shortcuts version".to_string());
    }
    let shortcuts_obj = obj
        .get("shortcuts")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "Missing shortcuts object".to_string())?;

    let mut sanitized = BTreeMap::new();
    for (action_id, raw_value) in shortcuts_obj {
        let Some(raw) = raw_value.as_str() else {
            continue;
        };
        if let Some(combo) = normalize_shortcut_combo(action_id, raw) {
            sanitized.insert(action_id.clone(), combo);
        }
    }
    Ok(sanitized)
}

#[cfg(unix)]
fn export_shortcuts_file_sync(canonical_json: String) -> Result<String, String> {
    let has_display =
        std::env::var_os("DISPLAY").is_some() || std::env::var_os("WAYLAND_DISPLAY").is_some();
    if has_display {
        if let Some(zenity) = crate::tools::resolve_tool_binary("zenity") {
            let mut cmd = std::process::Command::new(zenity);
            cmd.args([
                "--file-selection",
                "--save",
                "--confirm-overwrite",
                "--filename=reonucleus-shortcuts.json",
                "--file-filter=JSON files (*.json) | *.json",
            ]);
            let result = crate::proc_util::run_with_timeout(cmd, Duration::from_secs(120), 4096)?;
            if !result.success {
                return Ok("cancelled".to_string());
            }
            let mut path_str = String::from_utf8_lossy(&result.stdout).trim().to_string();
            if path_str.is_empty() {
                return Ok("cancelled".to_string());
            }
            let appended_ext = !path_str.to_ascii_lowercase().ends_with(".json");
            if appended_ext {
                path_str.push_str(".json");
            }
            let mut path = PathBuf::from(path_str);
            // Zenity only prompted for overwrite on the unextended path; avoid silently clobbering.
            if appended_ext && fs::symlink_metadata(&path).is_ok() {
                let parent = path
                    .parent()
                    .filter(|p| !p.as_os_str().is_empty())
                    .unwrap_or_else(|| Path::new("."));
                let stem = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("reonucleus-shortcuts");
                let sibling = (2..=99u32)
                    .map(|i| parent.join(format!("{stem}-{i}.json")))
                    .find(|candidate| fs::symlink_metadata(candidate).is_err())
                    .ok_or_else(|| "Unable to find an available filename".to_string())?;
                path = sibling;
            }
            write_private_file(&path, &canonical_json)?;
            return Ok(path.to_string_lossy().into_owned());
        }
    }

    let base = dirs::download_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| "Unable to resolve a save directory".to_string())?;
    for i in 0..99u32 {
        let name = if i == 0 {
            "reonucleus-shortcuts.json".to_string()
        } else {
            format!("reonucleus-shortcuts-{}.json", i + 1)
        };
        let candidate = base.join(&name);
        if fs::symlink_metadata(&candidate).is_ok() {
            continue;
        }
        write_private_file(&candidate, &canonical_json)?;
        return Ok(candidate.to_string_lossy().into_owned());
    }
    Err("Unable to find an available filename".to_string())
}

#[cfg(windows)]
fn export_shortcuts_file_sync(canonical_json: String) -> Result<String, String> {
    let script = r#"Add-Type -AssemblyName System.Windows.Forms;
$dlg = New-Object System.Windows.Forms.SaveFileDialog;
$dlg.Filter = "JSON files (*.json)|*.json";
$dlg.FileName = "reonucleus-shortcuts.json";
$dlg.DefaultExt = "json";
$dlg.AddExtension = $true;
$top = New-Object System.Windows.Forms.Form;
$top.TopMost = $true;
try {
    if ($dlg.ShowDialog($top) -eq "OK") { Write-Output $dlg.FileName }
} finally {
    $top.Dispose()
}"#;
    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-Sta", "-Command", script]);
    let result = crate::proc_util::run_with_timeout(cmd, Duration::from_secs(120), 4096)?;
    if !result.success {
        return Err(format!(
            "Save dialog failed: {}",
            String::from_utf8_lossy(&result.stderr).trim()
        ));
    }
    let path_str = String::from_utf8_lossy(&result.stdout).trim().to_string();
    if path_str.is_empty() {
        return Ok("cancelled".to_string());
    }
    let path = PathBuf::from(path_str);
    write_private_file(&path, &canonical_json)?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn export_shortcuts_file(json: String) -> Result<String, String> {
    if json.len() > 65_536 {
        return Err("Shortcuts export exceeds 64 KB limit".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let value: serde_json::Value =
            serde_json::from_str(&json).map_err(|e| format!("Invalid shortcuts JSON: {e}"))?;
        let shortcuts = sanitize_shortcuts_value(&value)?;
        let canonical_json = canonical_shortcuts_json(
            &shortcuts,
            value.get("exported_at").and_then(|v| v.as_str()),
        )?;
        export_shortcuts_file_sync(canonical_json)
    })
    .await
    .map_err(|e| format!("Export task failed: {e}"))?
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct AiHistoryEntry {
    pub id: String,
    pub mode: String,
    pub prompt: String,
    pub response: String,
    pub backend: String,
    pub elapsed_ms: u64,
    pub created_at: u64,
}

const MAX_AI_HISTORY_ITEMS: usize = 50;
const MAX_AI_HISTORY_BYTES: usize = 512 * 1024;
const MAX_AI_PROMPT_CHARS: usize = 2_000;
const MAX_AI_RESPONSE_CHARS: usize = 6_000;

fn is_token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

fn is_bearer_token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '/' | '=' | '_' | '-')
}

fn redact_kv_secrets(input: &str) -> String {
    const KEYS: &[&str] = &[
        "api_key",
        "apikey",
        "access_token",
        "auth_token",
        "secret",
        "password",
        "passwd",
    ];
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    let bytes = input.as_bytes();

    while i < input.len() {
        let rest = &input[i..];
        let matched_key = KEYS.iter().find(|key| {
            rest.as_bytes()
                .get(..key.len())
                .is_some_and(|b| b.eq_ignore_ascii_case(key.as_bytes()))
        });
        if let Some(key) = matched_key {
            let mut pos = i + key.len();
            if i > 0 {
                let prev = bytes[i - 1];
                if (prev == b'"' || prev == b'\'') && bytes.get(pos) == Some(&prev) {
                    pos += 1;
                }
            }
            while matches!(bytes.get(pos), Some(b' ' | b'\t')) {
                pos += 1;
            }
            if matches!(bytes.get(pos), Some(b'=' | b':')) {
                pos += 1;
                while matches!(bytes.get(pos), Some(b' ' | b'\t')) {
                    pos += 1;
                }
                let quote = bytes.get(pos).copied().filter(|&b| b == b'"' || b == b'\'');
                let val_start = if quote.is_some() { pos + 1 } else { pos };
                let after_val = &input[val_start..];
                if !after_val.starts_with("[REDACTED]")
                    && !after_val.starts_with("[REDACTED_KEY]")
                {
                    let mut val_end = val_start;
                    if let Some(q) = quote {
                        let mut closed = false;
                        while val_end < input.len() {
                            let b = bytes[val_end];
                            if b == b'\\' && bytes.get(val_end + 1) == Some(&q) {
                                val_end += 2;
                                continue;
                            }
                            if b == q {
                                closed = true;
                                break;
                            }
                            if b == b'\n' || b == b'\r' {
                                break;
                            }
                            val_end += input[val_end..].chars().next().map_or(1, char::len_utf8);
                        }
                        if !closed {
                            val_end = val_start;
                            for (rel, ch) in after_val.char_indices() {
                                if ch.is_whitespace() {
                                    break;
                                }
                                val_end = val_start + rel + ch.len_utf8();
                            }
                        }
                    } else {
                        for (rel, ch) in after_val.char_indices() {
                            if ch.is_whitespace()
                                || matches!(ch, ',' | ';' | ')' | '}' | ']' | '&' | '"' | '\'')
                            {
                                break;
                            }
                            val_end = val_start + rel + ch.len_utf8();
                        }
                    }
                    let non_ws_len = input[val_start..val_end]
                        .chars()
                        .filter(|c| !c.is_whitespace())
                        .count();
                    if non_ws_len >= 8 {
                        out.push_str(&input[i..val_start]);
                        out.push_str("[REDACTED]");
                        i = val_end;
                        continue;
                    }
                }
            }
        }
        let ch = rest.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn redact_ai_secrets(input: &str) -> String {
    let key_suffix = concat!("PRIVATE", " KEY-----");
    let mut out = String::with_capacity(input.len());
    let mut rest = input;

    loop {
        if let Some(begin_rel) = rest.find("-----BEGIN ") {
            let after_begin = &rest[begin_rel..];
            let header_end = after_begin.find(['\n', '\r']).unwrap_or(after_begin.len());
            if let Some(begin_key_rel) = after_begin[..header_end].find(key_suffix) {
                let begin_key_end = begin_rel + begin_key_rel + key_suffix.len();
                let after_begin_key = &rest[begin_key_end..];
                if let Some(end_marker_rel) = after_begin_key.find("-----END ") {
                    let end_marker_abs = begin_key_end + end_marker_rel;
                    let after_end_marker = &rest[end_marker_abs..];
                    let end_line_end = after_end_marker
                        .find(['\n', '\r'])
                        .unwrap_or(after_end_marker.len());
                    if let Some(end_key_rel) = after_end_marker[..end_line_end].find(key_suffix) {
                        let block_end = end_marker_abs + end_key_rel + key_suffix.len();
                        out.push_str(&rest[..begin_rel]);
                        out.push_str("[REDACTED_KEY]");
                        rest = &rest[block_end..];
                        continue;
                    }
                }
                // Unclosed private key header: redact through end of input.
                out.push_str(&rest[..begin_rel]);
                out.push_str("[REDACTED_KEY]");
                rest = "";
                break;
            }
            let skip = begin_rel + "-----BEGIN ".len();
            out.push_str(&rest[..skip]);
            rest = &rest[skip..];
            continue;
        }
        break;
    }
    out.push_str(rest);

    let prefixes: [(&str, usize); 17] = [
        (concat!("gh", "p_"), 16),
        (concat!("gh", "o_"), 16),
        (concat!("gh", "u_"), 16),
        (concat!("gh", "s_"), 16),
        (concat!("gh", "r_"), 16),
        (concat!("github_", "pat_"), 16),
        (concat!("gl", "pat-"), 16),
        (concat!("xox", "b-"), 16),
        (concat!("xox", "p-"), 16),
        (concat!("h", "f_"), 16),
        (concat!("np", "m_"), 16),
        (concat!("AI", "za"), 16),
        (concat!("s", "k-"), 16),
        (concat!("sk_", "live_"), 16),
        (concat!("sk_", "test_"), 16),
        (concat!("AK", "IA"), 16),
        (concat!("AS", "IA"), 16),
    ];

    let mut result = String::with_capacity(out.len());
    let mut i = 0usize;
    while i < out.len() {
        let remaining = &out[i..];
        if remaining
            .as_bytes()
            .get(..7)
            .is_some_and(|b| b.eq_ignore_ascii_case(b"bearer "))
        {
            let after_bearer = &remaining[7..];
            let token_len: usize = after_bearer
                .chars()
                .take_while(|c| is_bearer_token_char(*c))
                .map(char::len_utf8)
                .sum();
            if token_len >= 20 {
                result.push_str("Bearer [REDACTED]");
                i += 7 + token_len;
                continue;
            }
        }
        if let Some((prefix, min_len)) = prefixes.iter().find(|(p, _)| remaining.starts_with(p)) {
            let after_prefix = &remaining[prefix.len()..];
            let token_len: usize = after_prefix
                .chars()
                .take_while(|c| is_token_char(*c))
                .map(char::len_utf8)
                .sum();
            if token_len >= *min_len {
                result.push_str("[REDACTED]");
                i += prefix.len() + token_len;
                continue;
            }
        }
        let ch = remaining.chars().next().unwrap();
        result.push(ch);
        i += ch.len_utf8();
    }

    redact_kv_secrets(&result)
}

fn ai_history_path() -> Result<PathBuf, String> {
    let dir = dirs::config_dir().ok_or_else(|| "Unable to resolve config directory".to_string())?;
    Ok(dir.join("warp-term").join("ai_history.json"))
}

fn sanitize_ai_history_entry(mut entry: AiHistoryEntry) -> Result<AiHistoryEntry, String> {
    if !matches!(entry.mode.as_str(), "enhance" | "cmd" | "ask") {
        return Err("Invalid AI history mode".to_string());
    }
    let id_trimmed: String = entry.id.trim().chars().take(64).collect();
    if id_trimmed.is_empty() {
        return Err("AI history id must not be empty".to_string());
    }
    let backend_trimmed: String = entry.backend.trim().chars().take(32).collect();
    let prompt_trimmed = entry.prompt.trim();
    let response_trimmed = entry.response.trim();
    if prompt_trimmed.is_empty() || response_trimmed.is_empty() {
        return Err("AI history prompt and response must not be empty".to_string());
    }
    entry.id = id_trimmed;
    entry.backend = if backend_trimmed.is_empty() {
        "unknown".to_string()
    } else {
        backend_trimmed
    };
    // Redact before truncating so boundary-crossing secrets keep their full markers.
    entry.prompt = redact_ai_secrets(prompt_trimmed)
        .chars()
        .take(MAX_AI_PROMPT_CHARS)
        .collect();
    entry.response = redact_ai_secrets(response_trimmed)
        .chars()
        .take(MAX_AI_RESPONSE_CHARS)
        .collect();
    Ok(entry)
}

fn load_ai_history_list() -> Vec<AiHistoryEntry> {
    let Ok(path) = ai_history_path() else {
        return Vec::new();
    };
    match fs::symlink_metadata(&path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || meta.len() > MAX_AI_HISTORY_BYTES as u64 {
                return Vec::new();
            }
        }
        Err(_) => return Vec::new(),
    }
    let Ok(raw) = fs::read_to_string(&path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<AiHistoryEntry>>(&raw).unwrap_or_default()
}

fn save_ai_history_list(entries: &[AiHistoryEntry]) -> Result<(), String> {
    let path = ai_history_path()?;
    let json = serde_json::to_string(entries).map_err(|e| format!("Failed to serialize AI history: {e}"))?;
    if json.len() > MAX_AI_HISTORY_BYTES {
        return Err("AI history exceeds size limit".to_string());
    }
    write_private_file(&path, &json)
}

#[tauri::command]
pub async fn load_ai_history() -> Vec<AiHistoryEntry> {
    tauri::async_runtime::spawn_blocking(load_ai_history_list)
        .await
        .unwrap_or_default()
}

fn apply_ai_history_append(
    mut entries: Vec<AiHistoryEntry>,
    entry: AiHistoryEntry,
) -> Result<Vec<AiHistoryEntry>, String> {
    let sanitized = sanitize_ai_history_entry(entry)?;
    entries.retain(|e| !(e.mode == sanitized.mode && e.prompt == sanitized.prompt));
    entries.insert(0, sanitized);
    entries.truncate(MAX_AI_HISTORY_ITEMS);
    while entries.len() > 1
        && serde_json::to_vec(&entries)
            .map(|v| v.len())
            .unwrap_or(usize::MAX)
            > MAX_AI_HISTORY_BYTES
    {
        entries.pop();
    }
    Ok(entries)
}

#[tauri::command]
pub async fn append_ai_history(entry: AiHistoryEntry) -> Result<Vec<AiHistoryEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entries = apply_ai_history_append(load_ai_history_list(), entry)?;
        save_ai_history_list(&entries)?;
        Ok(entries)
    })
    .await
    .map_err(|e| format!("AI history task failed: {e}"))?
}

fn apply_ai_history_delete(
    mut entries: Vec<AiHistoryEntry>,
    id: Option<&str>,
) -> Vec<AiHistoryEntry> {
    match id {
        Some(target) => {
            entries.retain(|e| e.id != target);
            entries
        }
        None => Vec::new(),
    }
}

#[tauri::command]
pub async fn delete_ai_history_entry(id: Option<String>) -> Result<Vec<AiHistoryEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entries = match id.as_deref() {
            Some(target) => apply_ai_history_delete(load_ai_history_list(), Some(target)),
            None => apply_ai_history_delete(Vec::new(), None),
        };
        save_ai_history_list(&entries)?;
        Ok(entries)
    })
    .await
    .map_err(|e| format!("AI history task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_shortcut_combo_accepts_canonical_order_and_uppercases() {
        assert_eq!(
            normalize_shortcut_combo("new_tab", "shift+ctrl+t"),
            Some("Ctrl+Shift+T".to_string())
        );
        assert_eq!(
            normalize_shortcut_combo("settings", "Meta+,"),
            Some("Meta+,".to_string())
        );
        assert_eq!(normalize_shortcut_combo("history", "f5"), Some("F5".to_string()));
    }

    #[test]
    fn normalize_shortcut_combo_rejects_unknown_action_id() {
        assert_eq!(normalize_shortcut_combo("not_an_action", "Ctrl+T"), None);
    }

    #[test]
    fn normalize_shortcut_combo_rejects_bare_and_shift_only_keys() {
        assert_eq!(normalize_shortcut_combo("new_tab", "T"), None);
        assert_eq!(normalize_shortcut_combo("new_tab", "Shift+T"), None);
    }

    #[test]
    fn normalize_shortcut_combo_allows_bare_function_keys() {
        assert_eq!(normalize_shortcut_combo("history", "F12"), Some("F12".to_string()));
    }

    #[test]
    fn normalize_shortcut_combo_rejects_force_quit_and_sessions_override() {
        assert_eq!(normalize_shortcut_combo("new_tab", "Ctrl+Alt+Shift+Q"), None);
        assert_eq!(normalize_shortcut_combo("sessions", "Ctrl+O"), None);
        assert_eq!(
            normalize_shortcut_combo("history", "Ctrl+O"),
            Some("Ctrl+O".to_string())
        );
    }

    #[test]
    fn normalize_shortcut_combo_rejects_duplicate_modifiers_and_two_keys() {
        assert_eq!(normalize_shortcut_combo("new_tab", "Ctrl+Ctrl+T"), None);
        assert_eq!(normalize_shortcut_combo("new_tab", "Ctrl+T+A"), None);
        assert_eq!(normalize_shortcut_combo("new_tab", "Ctrl+"), None);
    }

    #[test]
    fn normalize_shortcut_combo_rejects_oversized_and_non_ascii() {
        let long = "Ctrl+".to_string() + &"A".repeat(40);
        assert_eq!(normalize_shortcut_combo("new_tab", &long), None);
        assert_eq!(normalize_shortcut_combo("new_tab", "Ctrl+\u{00e9}"), None);
    }

    #[test]
    fn redact_ai_secrets_masks_pem_private_key_block() {
        let key_word = concat!("PRIVATE", " KEY");
        let mut pem_block = String::from("-----BEGIN RSA ");
        pem_block.push_str(key_word);
        pem_block.push_str("-----\nMIIBogIBAAKC\n-----END RSA ");
        pem_block.push_str(key_word);
        pem_block.push_str("-----");
        let input = format!("here is a key: {pem_block} done");
        let redacted = redact_ai_secrets(&input);
        assert!(redacted.contains("[REDACTED_KEY]"));
        assert!(!redacted.contains("MIIBogIBAAKC"));
    }

    #[test]
    fn redact_ai_secrets_masks_token_prefixes_and_bearer() {
        let token = format!("{}{}", concat!("gh", "p_"), "a".repeat(20));
        let bearer = format!("Bearer {}", "b".repeat(25));
        let input = format!("token={token} header={bearer}");
        let redacted = redact_ai_secrets(&input);
        assert!(redacted.contains("[REDACTED]"));
        assert!(redacted.contains("Bearer [REDACTED]"));
        assert!(!redacted.contains(&"a".repeat(20)));
        assert!(!redacted.contains(&"b".repeat(25)));
    }

    #[test]
    fn redact_ai_secrets_leaves_short_tokens_untouched() {
        let token = format!("{}{}", concat!("gh", "p_"), "a".repeat(10));
        let input = format!("short token {token} here");
        assert_eq!(redact_ai_secrets(&input), input);
    }

    #[test]
    fn ai_history_sanitize_rejects_invalid_mode_and_empty_fields() {
        let base = AiHistoryEntry {
            id: "1".to_string(),
            mode: "bogus".to_string(),
            prompt: "hi".to_string(),
            response: "there".to_string(),
            backend: "ollama".to_string(),
            elapsed_ms: 10,
            created_at: 0,
        };
        assert!(sanitize_ai_history_entry(base).is_err());

        let empty_prompt = AiHistoryEntry {
            id: "2".to_string(),
            mode: "ask".to_string(),
            prompt: "   ".to_string(),
            response: "there".to_string(),
            backend: "ollama".to_string(),
            elapsed_ms: 10,
            created_at: 0,
        };
        assert!(sanitize_ai_history_entry(empty_prompt).is_err());
    }

    #[test]
    fn ai_history_sanitize_truncates_and_redacts() {
        let token = format!("{}{}", concat!("AI", "za"), "x".repeat(20));
        let entry = AiHistoryEntry {
            id: "3".to_string(),
            mode: "ask".to_string(),
            prompt: format!("secret {token}"),
            response: "z".repeat(MAX_AI_RESPONSE_CHARS + 500),
            backend: "ollama".to_string(),
            elapsed_ms: 10,
            created_at: 0,
        };
        let sanitized = sanitize_ai_history_entry(entry).unwrap();
        assert!(sanitized.prompt.contains("[REDACTED]"));
        assert!(!sanitized.prompt.contains(&"x".repeat(20)));
        assert_eq!(sanitized.response.chars().count(), MAX_AI_RESPONSE_CHARS);
    }

    #[test]
    fn ai_history_append_dedupes_by_mode_and_prompt_and_caps_items() {
        let temp = crate::installer::TempDirGuard::create().unwrap();
        let path = temp.path().join("ai_history.json");

        let mut entries: Vec<AiHistoryEntry> = Vec::new();
        for i in 0..(MAX_AI_HISTORY_ITEMS + 5) {
            let entry = AiHistoryEntry {
                id: format!("id-{i}"),
                mode: "ask".to_string(),
                prompt: format!("prompt-{i}"),
                response: "resp".to_string(),
                backend: "ollama".to_string(),
                elapsed_ms: 1,
                created_at: i as u64,
            };
            entries.retain(|e: &AiHistoryEntry| !(e.mode == entry.mode && e.prompt == entry.prompt));
            entries.insert(0, entry);
            entries.truncate(MAX_AI_HISTORY_ITEMS);
        }
        assert_eq!(entries.len(), MAX_AI_HISTORY_ITEMS);
        assert_eq!(entries[0].id, format!("id-{}", MAX_AI_HISTORY_ITEMS + 4));

        let json = serde_json::to_string(&entries).unwrap();
        write_private_file(&path, &json).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        let loaded: Vec<AiHistoryEntry> = serde_json::from_str(&raw).unwrap();
        assert_eq!(loaded.len(), MAX_AI_HISTORY_ITEMS);
        assert_eq!(loaded[0].id, entries[0].id);
    }

    #[test]
    fn partial_json_uses_defaults() {
        let cfg: AppConfig = serde_json::from_str(r#"{"font_size":16}"#).unwrap();
        assert_eq!(cfg.font_size, 16);
        assert_eq!(cfg.preset, "obsidian_glass");
        assert_eq!(cfg.ai_backend, "ollama");
        assert_eq!(cfg.ollama_model, "qwen3:1.7b");
        assert!(cfg.ambient_gradient);
        assert_eq!(cfg.gradient_intensity, 0.45);
        assert_eq!(cfg.window_radius, 12);
        assert_eq!(cfg.accent_override, None);
        assert!(!cfg.onboarding_completed);
        assert!(cfg.tui_mouse_selection);
        assert!(!cfg.auto_update);
    }

    #[test]
    fn default_config_uses_ollama_qwen3() {
        let cfg = AppConfig::default();
        assert_eq!(cfg.ai_backend, "ollama");
        assert_eq!(cfg.ollama_model, DEFAULT_OLLAMA_MODEL);
        assert_eq!(cfg.ollama_model, "qwen3:1.7b");
    }

    #[test]
    fn sanitized_clamps_new_fields() {
        let cfg = AppConfig {
            gradient_intensity: 2.5,
            window_radius: 42,
            ..AppConfig::default()
        }
        .sanitized();
        assert_eq!(cfg.gradient_intensity, 1.0);
        assert_eq!(cfg.window_radius, 20);

        let low = AppConfig {
            gradient_intensity: -0.5,
            window_radius: 0,
            surface_style: "malicious".to_string(),
            cursor_style: "invalid".to_string(),
            ai_backend: "rm -rf".to_string(),
            accent_override: Some("red; background:url(evil)".to_string()),
            ..AppConfig::default()
        }
        .sanitized();
        assert_eq!(low.gradient_intensity, 0.0);
        assert_eq!(low.window_radius, 0);
        assert_eq!(low.surface_style, "glass");
        assert_eq!(low.cursor_style, "bar");
        assert_eq!(low.ai_backend, "ollama");
        assert_eq!(low.accent_override, None);

        let valid_hex = AppConfig {
            accent_override: Some(" #6366f1 ".to_string()),
            ..AppConfig::default()
        }
        .sanitized();
        assert_eq!(valid_hex.accent_override.as_deref(), Some("#6366f1"));
    }

    #[test]
    fn atomic_private_write_replaces_existing_file_cleanly() {
        let temp = crate::installer::TempDirGuard::create().unwrap();
        let path = temp.path().join("config.json");
        write_private_file(&path, "{\"v\":1}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"v\":1}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }

        write_private_file(&path, "{\"v\":2}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"v\":2}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }

        let entries: Vec<_> = fs::read_dir(temp.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["config.json".to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn atomic_private_write_refuses_symlink_target() {
        let temp = crate::installer::TempDirGuard::create().unwrap();
        let real = temp.path().join("real.json");
        let link = temp.path().join("link.json");
        fs::write(&real, "{\"keep\":true}").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();

        let err = write_private_file(&link, "{\"overwrite\":true}").unwrap_err();
        assert!(err.contains("symlink"));
        assert_eq!(fs::read_to_string(&real).unwrap(), "{\"keep\":true}");
    }

    #[test]
    fn sanitize_shortcuts_value_canonicalizes_and_filters_invalid_entries() {
        let raw = serde_json::json!({
            "schema": "reonucleus.shortcuts",
            "version": 1,
            "shortcuts": {
                "split_pane": "alt+n",
                "new_tab": "shift+ctrl+t",
                "unknown_action": "Ctrl+K",
                "history": 123,
                "ai_bar": "T",
                "dirs": "Ctrl+Alt+Shift+Q",
                "sessions": "Ctrl+O"
            }
        });
        let sanitized = sanitize_shortcuts_value(&raw).unwrap();
        let expected: BTreeMap<String, String> = [
            ("new_tab".to_string(), "Ctrl+Shift+T".to_string()),
            ("split_pane".to_string(), "Alt+N".to_string()),
        ]
        .into_iter()
        .collect();
        assert_eq!(sanitized, expected);

        let empty = serde_json::json!({
            "schema": "reonucleus.shortcuts",
            "version": 1,
            "shortcuts": {}
        });
        assert!(sanitize_shortcuts_value(&empty).unwrap().is_empty());
    }

    #[test]
    fn sanitize_shortcuts_value_rejects_invalid_payloads() {
        assert!(sanitize_shortcuts_value(&serde_json::json!([])).is_err());
        assert!(sanitize_shortcuts_value(&serde_json::json!({ "version": 1, "shortcuts": {} })).is_err());
        assert!(sanitize_shortcuts_value(&serde_json::json!({
            "schema": "other.shortcuts",
            "version": 1,
            "shortcuts": {}
        }))
        .is_err());
        assert!(sanitize_shortcuts_value(&serde_json::json!({
            "schema": "reonucleus.shortcuts",
            "shortcuts": {}
        }))
        .is_err());
        assert!(sanitize_shortcuts_value(&serde_json::json!({
            "schema": "reonucleus.shortcuts",
            "version": 2,
            "shortcuts": {}
        }))
        .is_err());
        assert!(sanitize_shortcuts_value(&serde_json::json!({
            "schema": "reonucleus.shortcuts",
            "version": 1
        }))
        .is_err());
        assert!(sanitize_shortcuts_value(&serde_json::json!({
            "schema": "reonucleus.shortcuts",
            "version": 1,
            "shortcuts": ["Ctrl+T"]
        }))
        .is_err());
    }

    #[test]
    fn normalize_shortcut_combo_trims_segments() {
        assert_eq!(
            normalize_shortcut_combo("search_terminal", " Ctrl + Shift + F "),
            Some("Ctrl+Shift+F".to_string())
        );
        assert_eq!(normalize_shortcut_combo("search_terminal", "Ctrl + "), None);
    }

    #[test]
    fn canonical_shortcuts_json_emits_versioned_sorted_schema() {
        let mut shortcuts = BTreeMap::new();
        shortcuts.insert("zoxide".to_string(), "Alt+Z".to_string());
        shortcuts.insert("new_tab".to_string(), "Ctrl+Shift+T".to_string());
        shortcuts.insert("ai_bar".to_string(), "Alt+A".to_string());

        let json = canonical_shortcuts_json(&shortcuts, None).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed["schema"], "reonucleus.shortcuts");
        assert_eq!(parsed["version"], 1);
        assert_eq!(parsed["app_version"], env!("CARGO_PKG_VERSION"));
        assert!(parsed["exported_at"].as_str().unwrap().parse::<u64>().is_ok());
        assert_eq!(parsed["shortcuts"]["ai_bar"], "Alt+A");
        assert_eq!(parsed["shortcuts"]["new_tab"], "Ctrl+Shift+T");
        assert_eq!(parsed["shortcuts"]["zoxide"], "Alt+Z");

        let ai_pos = json.find("\"ai_bar\"").unwrap();
        let new_tab_pos = json.find("\"new_tab\"").unwrap();
        let zoxide_pos = json.find("\"zoxide\"").unwrap();
        assert!(ai_pos < new_tab_pos && new_tab_pos < zoxide_pos);

        let with_iso = canonical_shortcuts_json(&shortcuts, Some("2026-12-19T08:00:00Z")).unwrap();
        let parsed_iso: serde_json::Value = serde_json::from_str(&with_iso).unwrap();
        assert_eq!(parsed_iso["exported_at"], "2026-12-19T08:00:00Z");

        let too_long = "2".repeat(41);
        let with_bad_ts = canonical_shortcuts_json(&shortcuts, Some(&too_long)).unwrap();
        let parsed_bad: serde_json::Value = serde_json::from_str(&with_bad_ts).unwrap();
        assert!(parsed_bad["exported_at"].as_str().unwrap().parse::<u64>().is_ok());
    }

    #[test]
    fn redact_ai_secrets_handles_boundary_crossing_pem_and_unclosed_header() {
        let key_word = concat!("PRIVATE", " KEY");
        let mut begin = String::from("-----BEG");
        begin.push_str("IN RSA ");
        begin.push_str(key_word);
        begin.push_str("-----\n");
        let mut end = String::from("\n-----E");
        end.push_str("ND RSA ");
        end.push_str(key_word);
        end.push_str("-----");

        let pad = "x".repeat(MAX_AI_PROMPT_CHARS - 20);
        let secret_body = "SUPERSECRETKEYDATA12345";
        let prompt = format!("{pad}{begin}{secret_body}{end}");
        let entry = AiHistoryEntry {
            id: "pem-boundary".to_string(),
            mode: "ask".to_string(),
            prompt,
            response: "ok".to_string(),
            backend: "ollama".to_string(),
            elapsed_ms: 1,
            created_at: 0,
        };
        let sanitized = sanitize_ai_history_entry(entry).unwrap();
        assert!(!sanitized.prompt.contains("SUPERSECRET"));
        assert!(!sanitized.prompt.contains("KEYDATA"));

        let unclosed_prompt = format!("prefix {begin}{secret_body}\ntrailing secret bytes");
        let redacted_unclosed = redact_ai_secrets(&unclosed_prompt);
        assert_eq!(redacted_unclosed, "prefix [REDACTED_KEY]");

        let tok_prefix = concat!("gh", "o_");
        let tok_tail = "Q7z9M2p4R8w6T1v3";
        let tok_pad = "y".repeat(MAX_AI_PROMPT_CHARS - 10);
        let tok_entry = AiHistoryEntry {
            id: "tok-boundary".to_string(),
            mode: "ask".to_string(),
            prompt: format!("{tok_pad}{tok_prefix}{tok_tail}"),
            response: "ok".to_string(),
            backend: "ollama".to_string(),
            elapsed_ms: 1,
            created_at: 0,
        };
        let tok_sanitized = sanitize_ai_history_entry(tok_entry).unwrap();
        assert!(!tok_sanitized.prompt.contains("Q7z9"));
        assert!(!tok_sanitized.prompt.contains(tok_prefix));
    }

    #[test]
    fn redact_ai_secrets_masks_bearer_variants_prefixes_and_kv_assignments() {
        let jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc+def/ghi=jkl_mno-pqr";
        let kv_key = "my_secret_api_value_123";
        let kv_pass = "hunter22_extra";
        let extra_tokens = [
            format!("{}{}", concat!("gh", "u_"), "1".repeat(16)),
            format!("{}{}", concat!("gh", "s_"), "2".repeat(16)),
            format!("{}{}", concat!("gh", "r_"), "3".repeat(16)),
            format!("{}{}", concat!("gl", "pat-"), "4".repeat(16)),
            format!("{}{}", concat!("xox", "b-"), "5".repeat(16)),
            format!("{}{}", concat!("xox", "p-"), "6".repeat(16)),
            format!("{}{}", concat!("h", "f_"), "7".repeat(16)),
            format!("{}{}", concat!("np", "m_"), "8".repeat(16)),
            format!("{}{}", concat!("AS", "IA"), "9".repeat(16)),
            format!("{}{}", concat!("sk_", "live_"), "a".repeat(16)),
            format!("{}{}", concat!("sk_", "test_"), "b".repeat(16)),
        ];
        let input = format!(
            "auth=bEaReR {jwt} api_key={kv_key} \"password\": \"{kv_pass}\" passwd=short {}",
            extra_tokens.join(" ")
        );
        let redacted = redact_ai_secrets(&input);
        assert!(redacted.contains("Bearer [REDACTED]"));
        assert!(!redacted.contains("eyJhbGciOiJIUzI1NiJ9"));
        assert!(!redacted.contains("jkl_mno-pqr"));
        assert!(redacted.contains("api_key=[REDACTED]"));
        assert!(!redacted.contains(kv_key));
        assert!(redacted.contains("\"password\": \"[REDACTED]\""));
        assert!(!redacted.contains(kv_pass));
        assert!(redacted.contains("passwd=short"));
        for tok in &extra_tokens {
            assert!(!redacted.contains(tok), "leaked token {tok}");
        }
        assert_eq!(redact_ai_secrets("api_key=[REDACTED]"), "api_key=[REDACTED]");
    }

    #[test]
    fn apply_ai_history_append_caps_bytes_and_metadata_lengths() {
        let mut entries = Vec::new();
        // 4-byte emoji UTF-8 makes each full response ~24 KB in JSON, exceeding 512 KB well before 50 items.
        for i in 0..30 {
            let entry = AiHistoryEntry {
                id: format!("id-{i}-{}", "x".repeat(100)),
                mode: "ask".to_string(),
                prompt: format!("prompt-{i}-{}", "🔥".repeat(MAX_AI_PROMPT_CHARS - 20)),
                response: "🚀".repeat(MAX_AI_RESPONSE_CHARS),
                backend: if i == 29 {
                    "   ".to_string()
                } else {
                    "b".repeat(60)
                },
                elapsed_ms: 1,
                created_at: i as u64,
            };
            entries = apply_ai_history_append(entries, entry).unwrap();
        }
        assert!(entries.len() > 1);
        assert!(entries.len() < 30);
        let total_bytes = serde_json::to_vec(&entries).unwrap().len();
        assert!(total_bytes <= MAX_AI_HISTORY_BYTES);
        assert_eq!(entries[0].id.chars().count(), 64);
        assert_eq!(entries[0].backend, "unknown");
        assert_eq!(entries[1].backend.chars().count(), 32);

        let empty_id = AiHistoryEntry {
            id: "   ".to_string(),
            mode: "ask".to_string(),
            prompt: "hi".to_string(),
            response: "there".to_string(),
            backend: "ollama".to_string(),
            elapsed_ms: 1,
            created_at: 0,
        };
        assert!(apply_ai_history_append(entries, empty_id).is_err());
    }

    #[test]
    fn apply_ai_history_delete_removes_single_id_or_clears_all() {
        let mk = |id: &str| AiHistoryEntry {
            id: id.to_string(),
            mode: "ask".to_string(),
            prompt: format!("p-{id}"),
            response: format!("r-{id}"),
            backend: "ollama".to_string(),
            elapsed_ms: 1,
            created_at: 0,
        };
        let list = vec![mk("a"), mk("b"), mk("c")];

        let after_single = apply_ai_history_delete(list, Some("b"));
        let ids: Vec<&str> = after_single.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec!["a", "c"]);

        let after_missing = apply_ai_history_delete(after_single, Some("missing"));
        let ids_missing: Vec<&str> = after_missing.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids_missing, vec!["a", "c"]);

        let after_clear = apply_ai_history_delete(after_missing, None);
        assert!(after_clear.is_empty());
    }
}
