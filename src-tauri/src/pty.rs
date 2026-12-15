use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use std::thread;
use tauri::{AppHandle, Emitter, State};

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct PtyManager {
    sessions: Mutex<HashMap<String, PtySession>>,
}

#[derive(Clone, Serialize)]
struct PtyOutputPayload {
    id: String,
    data: String,
}

#[derive(Clone, Serialize)]
struct PtyExitPayload {
    id: String,
}

fn default_shell() -> String {
    #[cfg(unix)]
    {
        std::env::var("SHELL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "/bin/bash".to_string())
    }
    #[cfg(windows)]
    {
        if command_exists("pwsh.exe") {
            "pwsh.exe".to_string()
        } else {
            "powershell.exe".to_string()
        }
    }
}

#[cfg(windows)]
fn command_exists(bin: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|dir| dir.join(bin).is_file()))
        .unwrap_or(false)
}

#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    state: State<'_, PtyManager>,
    id: String,
    rows: u16,
    cols: u16,
    shell: Option<String>,
) -> Result<(), String> {
    {
        let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
        if let Some(existing) = sessions.get(&id) {
            let _ = existing.master.resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            });
            return Ok(());
        }
    }

    let shell_cmd = match shell
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != "auto")
    {
        Some(requested) => {
            let allowed = crate::tools::list_shells()
                .into_iter()
                .any(|opt| opt.path == requested);
            if !allowed {
                return Err("Unsupported shell selection".to_string());
            }
            requested
        }
        None => default_shell(),
    };

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("openpty failed: {e}"))?;

    let mut cmd = CommandBuilder::new(&shell_cmd);
    #[cfg(unix)]
    if shell_cmd.ends_with("bash") || shell_cmd.ends_with("zsh") {
        cmd.arg("-i");
    }
    if let Some(home) = dirs::home_dir() {
        cmd.cwd(home);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("spawn_command failed: {e}"))?;
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("clone reader failed: {e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("take writer failed: {e}"))?;

    let session = PtySession {
        master: pair.master,
        writer,
        child,
    };

    {
        let mut sessions = state.sessions.lock().map_err(|e| e.to_string())?;
        if let Some(mut old) = sessions.insert(id.clone(), session) {
            let _ = old.child.kill();
        }
    }

    let thread_id = id.clone();
    thread::spawn(move || {
        let mut buf = [0u8; 32768];
        let mut pending = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let data = decode_utf8_chunk(&mut pending, &buf[..n]);
                    if !data.is_empty() {
                        let _ = app.emit(
                            "pty-output",
                            PtyOutputPayload {
                                id: thread_id.clone(),
                                data,
                            },
                        );
                    }
                }
                Err(_) => break,
            }
        }
        if !pending.is_empty() {
            let data = String::from_utf8_lossy(&pending).into_owned();
            let _ = app.emit(
                "pty-output",
                PtyOutputPayload {
                    id: thread_id.clone(),
                    data,
                },
            );
        }
        let _ = app.emit("pty-exit", PtyExitPayload { id: thread_id });
    });

    Ok(())
}

#[tauri::command]
pub fn pty_write(state: State<'_, PtyManager>, id: String, data: String) -> Result<(), String> {
    let mut sessions = state.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions
        .get_mut(&id)
        .ok_or_else(|| format!("unknown pty session: {id}"))?;
    session
        .writer
        .write_all(data.as_bytes())
        .map_err(|e| format!("write failed: {e}"))?;
    session.writer.flush().map_err(|e| format!("flush failed: {e}"))
}

#[tauri::command]
pub fn pty_resize(
    state: State<'_, PtyManager>,
    id: String,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions
        .get(&id)
        .ok_or_else(|| format!("unknown pty session: {id}"))?;
    session
        .master
        .resize(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("resize failed: {e}"))
}

#[tauri::command]
pub fn pty_kill(state: State<'_, PtyManager>, id: String) -> Result<(), String> {
    let mut sessions = state.sessions.lock().map_err(|e| e.to_string())?;
    if let Some(mut session) = sessions.remove(&id) {
        let _ = session.child.kill();
    }
    Ok(())
}

fn decode_utf8_chunk(pending: &mut Vec<u8>, chunk: &[u8]) -> String {
    if pending.is_empty() {
        if let Ok(s) = std::str::from_utf8(chunk) {
            return s.to_string();
        }
    }

    pending.extend_from_slice(chunk);
    let mut out = String::new();
    let mut offset = 0;

    while offset < pending.len() {
        match std::str::from_utf8(&pending[offset..]) {
            Ok(valid) => {
                out.push_str(valid);
                offset = pending.len();
                break;
            }
            Err(err) => {
                let valid_len = err.valid_up_to();
                if valid_len > 0 {
                    out.push_str(
                        std::str::from_utf8(&pending[offset..offset + valid_len]).unwrap(),
                    );
                    offset += valid_len;
                }

                match err.error_len() {
                    Some(invalid_len) => {
                        out.push('\u{FFFD}');
                        offset += invalid_len;
                    }
                    None => break,
                }
            }
        }
    }

    pending.drain(..offset);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn carries_over_split_utf8_sequences() {
        let mut pending = Vec::new();
        // 4-byte emoji (🚀) and 3-byte box-drawing (─) split across chunks
        let emoji = "🚀".as_bytes();
        let box_char = "─".as_bytes();

        let mut first = b"ok ".to_vec();
        first.extend_from_slice(&emoji[..2]);
        assert_eq!(decode_utf8_chunk(&mut pending, &first), "ok ");
        assert_eq!(pending.len(), 2);

        let mut second = emoji[2..].to_vec();
        second.extend_from_slice(&box_char[..1]);
        assert_eq!(decode_utf8_chunk(&mut pending, &second), "🚀");
        assert_eq!(pending.len(), 1);

        assert_eq!(decode_utf8_chunk(&mut pending, &box_char[1..]), "─");
        assert!(pending.is_empty());
    }

    #[test]
    fn replaces_invalid_utf8_bytes_without_losing_following_text() {
        let mut pending = Vec::new();
        assert_eq!(
            decode_utf8_chunk(&mut pending, b"a\xffb"),
            "a\u{FFFD}b"
        );
        assert!(pending.is_empty());
    }
}
