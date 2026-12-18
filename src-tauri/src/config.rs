use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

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
    let Ok(meta) = fs::metadata(&path) else {
        return AppConfig::default();
    };
    if meta.len() > MAX_CONFIG_BYTES as u64 {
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
    let meta = fs::metadata(&path).ok()?;
    if meta.len() > 2 * 1024 * 1024 {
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

#[cfg(test)]
mod tests {
    use super::*;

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
        write_private_file(&path, "{\"v\":2}").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\"v\":2}");
    }
}
