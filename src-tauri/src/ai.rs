use serde::{Deserialize, Serialize};
use std::process::Command;
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize)]
pub struct AiResponse {
    pub text: String,
    pub is_error: bool,
    pub elapsed_ms: u64,
    pub backend: String,
}

fn find_in_path(bin: &str) -> bool {
    let Some(paths) = std::env::var_os("PATH") else {
        return false;
    };
    std::env::split_paths(&paths).any(|dir| {
        #[cfg(windows)]
        {
            dir.join(bin).is_file()
                || dir.join(format!("{bin}.exe")).is_file()
                || dir.join(format!("{bin}.cmd")).is_file()
        }
        #[cfg(not(windows))]
        {
            dir.join(bin).is_file()
        }
    })
}

fn resolve_backend(requested: &str) -> Option<String> {
    if requested != "auto" && !requested.trim().is_empty() {
        return Some(requested.trim().to_string());
    }
    for candidate in ["claude", "agy", "ollama"] {
        if find_in_path(candidate) {
            return Some(candidate.to_string());
        }
    }
    None
}

fn build_prompt(prompt: &str, mode: &str) -> String {
    let os_name = if cfg!(windows) { "Windows PowerShell" } else { "Linux/Unix bash" };
    match mode {
        "enhance" => format!(
            "Rewrite the following rough input into a clear, structured, high-signal prompt. Output ONLY the enhanced prompt with no preamble or commentary.\n\nInput:\n{prompt}"
        ),
        "cmd" => format!(
            "Output ONLY a single safe shell command for {os_name} that accomplishes the request. No markdown code fences, no backticks, no explanation.\n\nRequest:\n{prompt}"
        ),
        _ => format!("Provide a concise, direct answer:\n\n{prompt}"),
    }
}

fn strip_code_fences(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let without_lang = match rest.find('\n') {
            Some(idx) => &rest[idx + 1..],
            None => rest,
        };
        let without_end = without_lang.trim_end().strip_suffix("```").unwrap_or(without_lang);
        return without_end.trim().to_string();
    }
    trimmed.trim_matches('`').trim().to_string()
}

fn validate_ollama_model(model: &str) -> Result<&str, String> {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return Err("Invalid Ollama model name: model cannot be empty".to_string());
    }
    if trimmed.starts_with('-')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '-'))
    {
        return Err(format!("Invalid Ollama model name: {trimmed}"));
    }
    Ok(trimmed)
}

fn run_backend(backend: &str, full_prompt: &str, ollama_model: &str) -> Result<String, String> {
    let cmd = match backend {
        "claude" => {
            let mut c = Command::new("claude");
            c.args([
                "-p",
                "--model",
                "haiku",
                "--no-session-persistence",
                "--tools",
                "",
                "--",
                full_prompt,
            ]);
            c
        }
        "agy" => {
            let mut c = Command::new("agy");
            c.args([
                "--disable-slash-commands",
                "--sandbox",
                "--print-timeout",
                "40s",
                "-p",
                full_prompt,
            ]);
            c
        }
        "ollama" => {
            let model = validate_ollama_model(ollama_model)?;
            let mut c = Command::new("ollama");
            c.args(["run", model, full_prompt]);
            c
        }
        other => return Err(format!("Unsupported AI backend: {other}")),
    };

    let output = crate::proc_util::run_with_timeout(cmd, Duration::from_secs(45), 512 * 1024)
        .map_err(|e| format!("Failed to run {backend}: {e}"))?;

    if !output.success {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if detail.is_empty() {
            format!("{backend} exited with an error")
        } else {
            detail
        });
    }

    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[tauri::command]
pub async fn ai_query(
    prompt: String,
    mode: String,
    backend: String,
    ollama_model: String,
) -> AiResponse {
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let Some(chosen) = resolve_backend(&backend) else {
            return AiResponse {
                text: "No AI CLI found in PATH (checked: claude, agy, ollama).".to_string(),
                is_error: true,
                elapsed_ms: started.elapsed().as_millis() as u64,
                backend: "none".to_string(),
            };
        };

        let full_prompt = build_prompt(&prompt, &mode);
        match run_backend(&chosen, &full_prompt, &ollama_model) {
            Ok(raw) => {
                let text = if mode == "cmd" {
                    strip_code_fences(&raw)
                } else {
                    raw
                };
                AiResponse {
                    text,
                    is_error: false,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                    backend: chosen,
                }
            }
            Err(err) => AiResponse {
                text: err,
                is_error: true,
                elapsed_ms: started.elapsed().as_millis() as u64,
                backend: chosen,
            },
        }
    })
    .await
    .unwrap_or_else(|e| AiResponse {
        text: format!("AI task failed: {e}"),
        is_error: true,
        elapsed_ms: 0,
        backend: "none".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_fenced_and_inline_commands() {
        assert_eq!(strip_code_fences("```bash\nls -la\n```"), "ls -la");
        assert_eq!(strip_code_fences("```\ngit status\n```"), "git status");
        assert_eq!(strip_code_fences("`pwd`"), "pwd");
        assert_eq!(strip_code_fences("  echo hi  "), "echo hi");
    }

    #[test]
    fn validates_ollama_model_names() {
        assert_eq!(validate_ollama_model("llama3.2"), Ok("llama3.2"));
        assert_eq!(validate_ollama_model("  qwen2.5:7b  "), Ok("qwen2.5:7b"));
        assert_eq!(
            validate_ollama_model("library/llama3.2_v1-beta:latest"),
            Ok("library/llama3.2_v1-beta:latest")
        );

        assert!(validate_ollama_model("").is_err());
        assert!(validate_ollama_model("   ").is_err());
        assert!(validate_ollama_model("-bad").is_err());
        assert!(validate_ollama_model("--insecure").is_err());
        assert!(validate_ollama_model("llama; rm -rf /").is_err());
        assert!(validate_ollama_model("model name").is_err());
    }
}
