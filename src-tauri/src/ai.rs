use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize)]
pub struct AiResponse {
    pub text: String,
    pub is_error: bool,
    pub elapsed_ms: u64,
    pub backend: String,
}

fn ollama_socket_addr() -> SocketAddr {
    let default_addr = SocketAddr::from(([127, 0, 0, 1], 11434));
    let Ok(raw) = std::env::var("OLLAMA_HOST") else {
        return default_addr;
    };
    let trimmed = raw
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .trim_end_matches('/');
    if trimmed.is_empty() {
        return default_addr;
    }
    let normalized = if trimmed == "0.0.0.0" {
        "127.0.0.1:11434".to_string()
    } else if let Some(port) = trimmed.strip_prefix("0.0.0.0:") {
        format!("127.0.0.1:{port}")
    } else if trimmed.starts_with('[') {
        if trimmed.contains("]:") {
            trimmed.to_string()
        } else {
            format!("{trimmed}:11434")
        }
    } else if trimmed.contains(':') {
        trimmed.to_string()
    } else {
        format!("{trimmed}:11434")
    };

    if let Ok(addr) = normalized.parse::<SocketAddr>() {
        return addr;
    }
    normalized
        .to_socket_addrs()
        .ok()
        .and_then(|mut it| it.next())
        .unwrap_or(default_addr)
}

pub fn ensure_ollama_server_running(ollama_bin: &Path) -> Result<SocketAddr, String> {
    let addr = ollama_socket_addr();
    if TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok() {
        return Ok(addr);
    }

    let mut cmd = Command::new(ollama_bin);
    cmd.arg("serve")
        .env("PATH", crate::tools::augmented_path_env())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS (0x00000008) | CREATE_NO_WINDOW (0x08000000)
        cmd.creation_flags(0x08000008);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    cmd.spawn()
        .map_err(|e| format!("Failed to start background Ollama service: {e}"))?;

    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        if TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok() {
            return Ok(addr);
        }
        std::thread::sleep(Duration::from_millis(150));
    }

    Err(format!(
        "Ollama service did not become reachable at {addr} within 8s"
    ))
}

fn resolve_backend_with<F>(requested: &str, has_bin: F) -> Option<String>
where
    F: Fn(&str) -> bool,
{
    if requested != "auto" && !requested.trim().is_empty() {
        return Some(requested.trim().to_string());
    }
    for candidate in ["ollama", "agy", "claude"] {
        if has_bin(candidate) {
            return Some(candidate.to_string());
        }
    }
    None
}

fn resolve_backend(requested: &str) -> Option<String> {
    resolve_backend_with(requested, |c| crate::tools::resolve_tool_binary(c).is_some())
}

fn build_prompt(prompt: &str, mode: &str) -> String {
    let os_name = if cfg!(windows) {
        "Windows PowerShell 5.1 / cmd (avoid '&&' chaining; use ';' if needed)"
    } else {
        "Linux/Unix bash"
    };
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

fn strip_think_blocks(raw: &str) -> String {
    let mut out = raw.to_string();
    while let Some(start) = out.find("<think>") {
        if let Some(rel_end) = out[start..].find("</think>") {
            let end = start + rel_end + "</think>".len();
            out.replace_range(start..end, "");
        } else {
            out.truncate(start);
            break;
        }
    }
    out.trim().to_string()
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

fn ollama_http_request_with_timeouts(
    addr: SocketAddr,
    method: &str,
    path: &str,
    body: Option<&str>,
    connect_timeout: Duration,
    io_timeout: Duration,
) -> Result<(u16, String), String> {
    let mut stream = TcpStream::connect_timeout(&addr, connect_timeout)
        .map_err(|e| format!("Failed to connect to Ollama at {addr}: {e}"))?;
    let _ = stream.set_read_timeout(Some(io_timeout));
    let _ = stream.set_write_timeout(Some(io_timeout));

    let request = match body {
        Some(json_body) => format!(
            "{method} {path} HTTP/1.0\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json_body}",
            json_body.len()
        ),
        None => format!(
            "{method} {path} HTTP/1.0\r\nHost: {addr}\r\nConnection: close\r\n\r\n"
        ),
    };

    stream
        .write_all(request.as_bytes())
        .map_err(|e| format!("Failed to send request to Ollama: {e}"))?;

    let mut raw = Vec::new();
    stream
        .take(4 * 1024 * 1024)
        .read_to_end(&mut raw)
        .map_err(|e| format!("Failed to read response from Ollama: {e}"))?;

    let text = String::from_utf8_lossy(&raw).into_owned();
    let (headers, resp_body) = if let Some(idx) = text.find("\r\n\r\n") {
        (&text[..idx], &text[idx + 4..])
    } else if let Some(idx) = text.find("\n\n") {
        (&text[..idx], &text[idx + 2..])
    } else {
        ("", text.as_str())
    };

    let status = headers
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .unwrap_or(500);

    Ok((status, resp_body.to_string()))
}

fn ollama_http_request(
    addr: SocketAddr,
    method: &str,
    path: &str,
    body: Option<&str>,
) -> Result<(u16, String), String> {
    ollama_http_request_with_timeouts(
        addr,
        method,
        path,
        body,
        Duration::from_secs(5),
        Duration::from_secs(45),
    )
}

/// Fast, non-spawning check against a running Ollama daemon (`GET /api/tags`)
/// so system-installed daemons with custom `OLLAMA_MODELS` directories are detected.
pub fn is_model_in_running_ollama(model: &str) -> bool {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return false;
    }
    let normalized = trimmed.strip_prefix("library/").unwrap_or(trimmed);
    let with_latest = if normalized.contains(':') {
        None
    } else {
        Some(format!("{normalized}:latest"))
    };

    let Ok((status, body)) = ollama_http_request_with_timeouts(
        ollama_socket_addr(),
        "GET",
        "/api/tags",
        None,
        Duration::from_millis(150),
        Duration::from_millis(500),
    ) else {
        return false;
    };
    if !(200..300).contains(&status) {
        return false;
    }
    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&body) else {
        return false;
    };
    let Some(models) = parsed.get("models").and_then(|v| v.as_array()) else {
        return false;
    };
    models.iter().any(|entry| {
        let name = entry
            .get("name")
            .and_then(|v| v.as_str())
            .or_else(|| entry.get("model").and_then(|v| v.as_str()));
        match name {
            Some(found) => {
                found == trimmed
                    || found == normalized
                    || with_latest.as_deref() == Some(found)
            }
            None => false,
        }
    })
}

fn ollama_generate(addr: SocketAddr, model: &str, prompt: &str) -> Result<String, (u16, String)> {
    let payload = serde_json::json!({
        "model": model,
        "prompt": prompt,
        "stream": false,
        "think": false
    })
    .to_string();

    let (status, body) = ollama_http_request(addr, "POST", "/api/generate", Some(&payload))
        .map_err(|e| (503, e))?;

    let parsed = serde_json::from_str::<serde_json::Value>(&body).ok();
    if (200..300).contains(&status) {
        if let Some(resp) = parsed
            .as_ref()
            .and_then(|v| v.get("response"))
            .and_then(|v| v.as_str())
        {
            return Ok(resp.trim().to_string());
        }
    }

    let detail = parsed
        .as_ref()
        .and_then(|v| v.get("error"))
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if body.trim().is_empty() {
                format!("Ollama returned HTTP {status}")
            } else {
                body.trim().to_string()
            }
        });
    Err((status, detail))
}

fn pick_installed_ollama_model(addr: SocketAddr) -> Option<String> {
    let (status, body) = ollama_http_request(addr, "GET", "/api/tags", None).ok()?;
    if !(200..300).contains(&status) {
        return None;
    }
    let parsed = serde_json::from_str::<serde_json::Value>(&body).ok()?;
    let models = parsed.get("models")?.as_array()?;
    let names: Vec<String> = models
        .iter()
        .filter_map(|m| m.get("name").and_then(|n| n.as_str()).map(str::to_string))
        .collect();
    if names
        .iter()
        .any(|n| n == crate::config::DEFAULT_OLLAMA_MODEL)
    {
        return Some(crate::config::DEFAULT_OLLAMA_MODEL.to_string());
    }
    names.into_iter().next()
}

fn run_ollama_backend(full_prompt: &str, ollama_model: &str) -> Result<String, String> {
    let model = validate_ollama_model(ollama_model)?;
    let Some(ollama_bin) = crate::tools::resolve_tool_binary("ollama") else {
        return Err(
            "Ollama is not installed yet. Open Settings → Run Tool Setup to install Ollama + Qwen3 1.7B in the background."
                .to_string(),
        );
    };
    let addr = ensure_ollama_server_running(&ollama_bin)?;

    match ollama_generate(addr, model, full_prompt) {
        Ok(text) => Ok(text),
        Err((status, detail))
            if status == 404 || detail.to_ascii_lowercase().contains("not found") =>
        {
            let Some(fallback) = pick_installed_ollama_model(addr) else {
                return Err(
                    "No local Ollama model is installed yet. Open Settings → Run Tool Setup to download Qwen3 1.7B automatically in the background."
                        .to_string(),
                );
            };
            ollama_generate(addr, &fallback, full_prompt).map_err(|(_, e)| e)
        }
        Err((_, detail)) => Err(detail),
    }
}

fn run_backend(backend: &str, full_prompt: &str, ollama_model: &str) -> Result<String, String> {
    if backend == "ollama" {
        return run_ollama_backend(full_prompt, ollama_model);
    }

    let bin = crate::tools::resolve_tool_binary(backend)
        .unwrap_or_else(|| PathBuf::from(backend));
    let mut cmd = match backend {
        "claude" => {
            let mut c = Command::new(bin);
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
            let mut c = Command::new(bin);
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
        other => return Err(format!("Unsupported AI backend: {other}")),
    };
    cmd.env("PATH", crate::tools::augmented_path_env());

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
                text: "No local AI engine found yet. Open Settings → Run Tool Setup to install Ollama + Qwen3 1.7B automatically in the background.".to_string(),
                is_error: true,
                elapsed_ms: started.elapsed().as_millis() as u64,
                backend: "none".to_string(),
            };
        };

        let full_prompt = build_prompt(&prompt, &mode);
        match run_backend(&chosen, &full_prompt, &ollama_model) {
            Ok(raw) => {
                let cleaned = strip_think_blocks(&raw);
                let text = if mode == "cmd" {
                    strip_code_fences(&cleaned)
                } else {
                    cleaned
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

    #[test]
    fn strips_think_blocks_cleanly() {
        assert_eq!(
            strip_think_blocks("<think>reasoning here</think>\nls -la\n"),
            "ls -la"
        );
        assert_eq!(
            strip_think_blocks("prefix <think>a</think> middle <think>b</think> suffix"),
            "prefix  middle  suffix"
        );
        assert_eq!(strip_think_blocks("plain answer"), "plain answer");
        assert_eq!(strip_think_blocks("<think>unclosed"), "");
    }

    #[test]
    fn resolve_backend_auto_prefers_ollama_first() {
        assert_eq!(resolve_backend("ollama"), Some("ollama".to_string()));
        assert_eq!(resolve_backend("  claude  "), Some("claude".to_string()));
        assert_eq!(
            resolve_backend_with("auto", |b| matches!(b, "ollama" | "agy" | "claude")),
            Some("ollama".to_string())
        );
        assert_eq!(
            resolve_backend_with("auto", |b| matches!(b, "agy" | "claude")),
            Some("agy".to_string())
        );
        assert_eq!(
            resolve_backend_with("auto", |b| b == "claude"),
            Some("claude".to_string())
        );
        assert_eq!(resolve_backend_with("auto", |_| false), None);
    }
}
