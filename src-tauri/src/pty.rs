use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

static DISPLAY_REFRESH_HZ: AtomicU32 = AtomicU32::new(60);

pub(crate) fn burst_window_for_refresh_hz(hz: u32) -> Duration {
    let clamped = hz.clamp(30, 360);
    let frame_ms = 1000 / clamped;
    Duration::from_millis((frame_ms / 5).clamp(1, 4) as u64)
}

#[tauri::command]
pub fn set_display_refresh_rate(hz: u32) -> u32 {
    let clamped = hz.clamp(30, 360);
    DISPLAY_REFRESH_HZ.store(clamped, Ordering::Relaxed);
    clamped
}

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    // Feeds the dedicated writer thread; dropping it (session teardown) stops that thread.
    write_tx: SyncSender<Vec<u8>>,
    child: Box<dyn Child + Send + Sync>,
    pid: Option<u32>,
    osc_cwd: Arc<Mutex<Option<String>>>,
    shell_cmd: String,
    last_size: (u16, u16),
}

#[derive(Default, Clone)]
pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
}

pub type SessionCwdSources = (Option<u32>, Arc<Mutex<Option<String>>>);

impl PtyManager {
    pub fn kill_all(&self) {
        // Retry briefly so an in-flight resize or CWD snapshot cannot cause kill_all to silently
        // skip tearing down child shells, while bounding wait time so force-quit never deadlocks.
        let deadline = Instant::now() + Duration::from_millis(200);
        let drained = loop {
            if let Ok(mut map) = self.sessions.try_lock() {
                break Some(map.drain().collect::<Vec<_>>());
            }
            if Instant::now() >= deadline {
                break None;
            }
            thread::sleep(Duration::from_millis(5));
        };
        if let Some(sessions) = drained {
            for (_, s) in sessions {
                terminate_pty_session(s, true);
            }
        }
    }

    pub fn snapshot_session_cwd_sources(&self, id: &str) -> Option<SessionCwdSources> {
        let sessions = self.sessions.lock().ok()?;
        sessions.get(id).map(|s| (s.pid, Arc::clone(&s.osc_cwd)))
    }
}

pub fn resolve_cwd_from_sources(
    pid: Option<u32>,
    osc_cwd: &Arc<Mutex<Option<String>>>,
) -> Option<std::path::PathBuf> {
    #[cfg(target_os = "linux")]
    if let Some(pid) = pid {
        if let Ok(p) = std::fs::read_link(format!("/proc/{pid}/cwd")) {
            if p.is_dir() {
                return Some(p);
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = pid;
    if let Ok(guard) = osc_cwd.lock() {
        if let Some(ref dir) = *guard {
            let p = std::path::PathBuf::from(dir);
            if p.is_dir() {
                return Some(p);
            }
        }
    }
    None
}

#[cfg(unix)]
extern "C" {
    fn getpgrp() -> i32;
    fn killpg(pgrp: i32, sig: i32) -> i32;
}

#[cfg(any(unix, test))]
fn valid_target_pgids(
    fg_pgid: Option<i32>,
    child_pid: Option<u32>,
    self_pgid: i32,
    self_pid: i32,
) -> Vec<i32> {
    let mut targets = Vec::with_capacity(2);
    for candidate in [fg_pgid, child_pid.and_then(|p| i32::try_from(p).ok())]
        .into_iter()
        .flatten()
    {
        // Reject <= 1 so killpg never signals -1 (all user processes) or 0 (self group).
        if candidate > 1
            && candidate != self_pgid
            && candidate != self_pid
            && !targets.contains(&candidate)
        {
            targets.push(candidate);
        }
    }
    targets
}

#[cfg(unix)]
fn signal_pty_process_groups(fg_pgid: Option<i32>, child_pid: Option<u32>) {
    const SIGHUP: i32 = 1;
    let self_pgid = unsafe { getpgrp() };
    let self_pid = i32::try_from(std::process::id()).unwrap_or(0);
    for pgid in valid_target_pgids(fg_pgid, child_pid, self_pgid, self_pid) {
        unsafe {
            let _ = killpg(pgid, SIGHUP);
        }
    }
}

#[cfg(any(windows, test))]
fn is_valid_windows_target_pid(pid: Option<u32>, self_pid: u32) -> Option<u32> {
    pid.filter(|&p| p > 4 && p != self_pid)
}

fn terminate_pty_session(session: PtySession, wait_inline: bool) {
    let PtySession {
        master,
        write_tx,
        child,
        pid,
        ..
    } = session;

    #[cfg(unix)]
    let fg_pgid = master.process_group_leader();

    // Drop master/writer queue first so foreground shells/TUIs observe PTY hangup promptly.
    drop(master);
    drop(write_tx);

    let kill_tree_and_reap = move || {
        #[cfg(unix)]
        signal_pty_process_groups(fg_pgid, pid);
        #[cfg(windows)]
        if let Some(p) = is_valid_windows_target_pid(pid, std::process::id()) {
            let mut cmd = std::process::Command::new("taskkill.exe");
            cmd.args(["/PID", &p.to_string(), "/T", "/F"]);
            let _ = crate::proc_util::run_with_timeout(
                cmd,
                Duration::from_millis(1200),
                1024,
            );
        }

        let mut child = child;
        let _ = child.kill();
        if wait_inline {
            let _ = child.try_wait();
        } else {
            let _ = child.wait();
        }
    };

    if wait_inline {
        kill_tree_and_reap();
    } else {
        thread::spawn(kill_tree_and_reap);
    }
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

fn resize_decision(current: (u16, u16), rows: u16, cols: u16) -> Option<(u16, u16)> {
    let next = (rows.max(1), cols.max(1));
    if next == current {
        None
    } else {
        Some(next)
    }
}

#[tauri::command]
pub async fn pty_spawn(
    app: AppHandle,
    state: State<'_, PtyManager>,
    id: String,
    rows: u16,
    cols: u16,
    shell: Option<String>,
    cwd: Option<String>,
) -> Result<(), String> {
    let manager = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        pty_spawn_sync(app, &manager, id, rows, cols, shell, cwd)
    })
    .await
    .map_err(|e| format!("spawn task failed: {e}"))?
}

const MAX_PTY_SESSIONS: usize = 64;
const MAX_PTY_WRITE_BYTES: usize = 1024 * 1024;

fn validate_pty_session_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 128 || !id.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("Invalid PTY session identifier".to_string());
    }
    Ok(())
}

fn pty_spawn_sync(
    app: AppHandle,
    state: &PtyManager,
    id: String,
    rows: u16,
    cols: u16,
    shell: Option<String>,
    cwd: Option<String>,
) -> Result<(), String> {
    validate_pty_session_id(&id)?;
    {
        let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
        if !sessions.contains_key(&id) && sessions.len() >= MAX_PTY_SESSIONS {
            return Err(format!("Maximum active PTY sessions ({MAX_PTY_SESSIONS}) reached"));
        }
    }
    {
        let mut sessions = state.sessions.lock().map_err(|e| e.to_string())?;
        if let Some(existing) = sessions.get_mut(&id) {
            if let Some(next) = resize_decision(existing.last_size, rows, cols) {
                if existing
                    .master
                    .resize(PtySize {
                        rows: next.0,
                        cols: next.1,
                        pixel_width: 0,
                        pixel_height: 0,
                    })
                    .is_ok()
                {
                    existing.last_size = next;
                }
            }
            return Ok(());
        }
    }

    let shell_cmd = match shell
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != "auto")
    {
        Some(requested) => {
            let allowed = crate::tools::list_shells_sync()
                .into_iter()
                .any(|opt| opt.path == requested);
            if allowed {
                requested
            } else {
                // Fall back safely if a previously configured shell was uninstalled
                // or is not in the detected allowlist.
                default_shell()
            }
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
    let initial_cwd = cwd
        .as_deref()
        .map(str::trim)
        .filter(|dir| !dir.is_empty() && std::path::Path::new(dir).is_dir())
        .map(str::to_string);
    if let Some(ref dir) = initial_cwd {
        cmd.cwd(dir);
    } else if let Some(home) = dirs::home_dir() {
        cmd.cwd(home);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("PATH", crate::tools::augmented_path_env());

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("spawn_command failed: {e}"))?;
    let pid = child.process_id();
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("clone reader failed: {e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("take writer failed: {e}"))?;

    let osc_cwd = Arc::new(Mutex::new(initial_cwd));
    let osc_cwd_clone = Arc::clone(&osc_cwd);

    let session = PtySession {
        master: pair.master,
        write_tx: spawn_ordered_pty_writer(writer)?,
        child,
        pid,
        osc_cwd,
        shell_cmd,
        last_size: (rows.max(1), cols.max(1)),
    };

    let replaced = {
        let mut sessions = state.sessions.lock().map_err(|e| e.to_string())?;
        sessions.insert(id.clone(), session)
    };
    if let Some(old) = replaced {
        terminate_pty_session(old, false);
    }

    let (tx, rx) = sync_channel::<Vec<u8>>(64);
    thread::spawn(move || {
        let mut buf = [0u8; 32768];
        loop {
            match reader.read(&mut buf) {
                Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });

    let thread_id = id.clone();
    thread::spawn(move || {
        const MAX_BATCH_BYTES: usize = 131072;
        const BURST_THRESHOLD: usize = 1024;
        let mut pending = Vec::new();

        while let Ok(first) = rx.recv() {
            let mut batch = first;
            while batch.len() < MAX_BATCH_BYTES {
                match rx.try_recv() {
                    Ok(next) => batch.extend_from_slice(&next),
                    Err(_) => break,
                }
            }
            if batch.len() >= BURST_THRESHOLD && batch.len() < MAX_BATCH_BYTES {
                let burst_window =
                    burst_window_for_refresh_hz(DISPLAY_REFRESH_HZ.load(Ordering::Relaxed));
                let window_end = Instant::now() + burst_window;
                while batch.len() < MAX_BATCH_BYTES {
                    let Some(rem) = window_end.checked_duration_since(Instant::now()) else {
                        break;
                    };
                    if rem.is_zero() {
                        break;
                    }
                    match rx.recv_timeout(rem) {
                        Ok(next) => batch.extend_from_slice(&next),
                        Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => break,
                    }
                }
            }

            let data = decode_utf8_owned(&mut pending, batch);
            if !data.is_empty() {
                if let Some(new_cwd) = data.contains("\x1b]").then(|| extract_osc_cwd(&data)).flatten() {
                    if std::path::Path::new(&new_cwd).is_dir() {
                        if let Ok(mut guard) = osc_cwd_clone.lock() {
                            *guard = Some(new_cwd);
                        }
                    }
                }
                let _ = app.emit(
                    "pty-output",
                    PtyOutputPayload {
                        id: thread_id.clone(),
                        data,
                    },
                );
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

const PTY_WRITE_CHUNK: usize = 2048;

fn write_pty_chunked_raw(writer: &mut dyn Write, bytes: &[u8]) -> Result<(), String> {
    let multi_chunk = bytes.len() > PTY_WRITE_CHUNK;
    for (idx, chunk) in bytes.chunks(PTY_WRITE_CHUNK).enumerate() {
        if multi_chunk && idx > 0 {
            thread::sleep(Duration::from_millis(1));
        }
        writer
            .write_all(chunk)
            .map_err(|e| format!("write failed: {e}"))?;
        writer.flush().map_err(|e| format!("flush failed: {e}"))?;
    }
    Ok(())
}

const PTY_WRITE_QUEUE_CAP: usize = 512;

/// Owns `writer` on a dedicated thread so every payload (multi-chunk pastes included) reaches
/// the PTY in exact FIFO send order. The thread ends when all senders drop or a write fails.
fn spawn_ordered_pty_writer(
    mut writer: Box<dyn Write + Send>,
) -> Result<SyncSender<Vec<u8>>, String> {
    let (tx, rx) = sync_channel::<Vec<u8>>(PTY_WRITE_QUEUE_CAP);
    thread::Builder::new()
        .name("pty-writer".to_string())
        .spawn(move || {
            while let Ok(bytes) = rx.recv() {
                if write_pty_chunked_raw(&mut *writer, &bytes).is_err() {
                    break;
                }
            }
        })
        .map_err(|e| format!("failed to spawn pty writer thread: {e}"))?;
    Ok(tx)
}

/// Queues bytes for the session's writer. `try_send` is a non-blocking O(1) bounded push, so
/// doing it under the sessions lock fixes FIFO order without risking lock stalls or unbounded RAM.
fn send_to_session(manager: &PtyManager, id: &str, bytes: Vec<u8>) -> Result<(), String> {
    let sessions = manager.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions
        .get(id)
        .ok_or_else(|| format!("unknown pty session: {id}"))?;
    if bytes.is_empty() {
        return Ok(());
    }
    session.write_tx.try_send(bytes).map_err(|err| match err {
        TrySendError::Full(_) => "pty input queue full".to_string(),
        TrySendError::Disconnected(_) => "pty writer closed".to_string(),
    })
}

#[tauri::command]
pub fn pty_write(
    state: State<'_, PtyManager>,
    id: String,
    data: String,
) -> Result<(), String> {
    if data.len() > MAX_PTY_WRITE_BYTES {
        return Err(format!("PTY write exceeds {MAX_PTY_WRITE_BYTES} byte limit"));
    }
    send_to_session(&state, &id, data.into_bytes())
}

#[cfg(target_os = "linux")]
fn linux_proc_has_foreground_child(pid: u32) -> bool {
    let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else {
        return false;
    };
    let Some((_, rest)) = stat.rsplit_once(')') else {
        return false;
    };
    let mut fields = rest.split_whitespace();
    let Some(pgrp) = fields.nth(2).and_then(|s| s.parse::<i32>().ok()) else {
        return false;
    };
    let Some(tpgid) = fields.nth(2).and_then(|s| s.parse::<i32>().ok()) else {
        return false;
    };
    tpgid > 0 && tpgid != pgrp
}

fn session_has_foreground_child(session: &PtySession) -> bool {
    #[cfg(unix)]
    {
        if let Some(fg_pgid) = session
            .master
            .process_group_leader()
            .filter(|&pgid| pgid > 0)
        {
            return Some(fg_pgid as u32) != session.pid;
        }
        #[cfg(target_os = "linux")]
        if let Some(pid) = session.pid {
            return linux_proc_has_foreground_child(pid);
        }
        false
    }
    #[cfg(not(unix))]
    {
        let _ = session;
        false
    }
}

#[cfg(target_os = "linux")]
fn linux_fg_pgid(session: &PtySession) -> Option<u32> {
    if let Some(fg) = session
        .master
        .process_group_leader()
        .filter(|&pgid| pgid > 1)
    {
        return u32::try_from(fg).ok();
    }
    let pid = session.pid?;
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let (_, rest) = stat.rsplit_once(')')?;
    let tpgid = rest.split_whitespace().nth(5)?.parse::<i32>().ok()?;
    if tpgid > 1 {
        u32::try_from(tpgid).ok()
    } else {
        None
    }
}

#[cfg(target_os = "linux")]
fn linux_proc_matches_ai_cli(pid: u32) -> bool {
    if let Ok(comm) = std::fs::read_to_string(format!("/proc/{pid}/comm")) {
        if crate::tools::is_ai_cli_cmdline(&comm) {
            return true;
        }
    }
    if let Ok(bytes) = std::fs::read(format!("/proc/{pid}/cmdline")) {
        let cmdline = String::from_utf8_lossy(&bytes);
        if crate::tools::is_ai_cli_cmdline(&cmdline) {
            return true;
        }
    }
    false
}

#[cfg(target_os = "linux")]
fn linux_session_is_ai_cli(session: &PtySession, launched_ai_cli: bool) -> bool {
    let Some(fg_pid) = linux_fg_pgid(session) else {
        return false;
    };
    // Foreground group equals the shell itself -> plain terminal prompt.
    if Some(fg_pid) == session.pid {
        return false;
    }
    if linux_proc_matches_ai_cli(fg_pid) {
        return true;
    }
    if let Ok(children) = std::fs::read_to_string(format!("/proc/{fg_pid}/task/{fg_pid}/children")) {
        for child_pid in children
            .split_whitespace()
            .filter_map(|s| s.parse::<u32>().ok())
        {
            if linux_proc_matches_ai_cli(child_pid) {
                return true;
            }
        }
    }
    launched_ai_cli
}

#[cfg(windows)]
fn windows_session_is_ai_cli(shell_pid: Option<u32>, launched_ai_cli: bool) -> bool {
    use std::collections::{HashSet, VecDeque};
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    extern "system" {
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> *mut c_void;
        fn Process32FirstW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    let Some(root_pid) = shell_pid else {
        return false;
    };

    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot.is_null() || snapshot.addr() == usize::MAX {
        return false;
    }

    let mut entries: Vec<(u32, u32, String)> = Vec::new();
    let mut entry: ProcessEntry32W = unsafe { zeroed() };
    entry.dw_size = size_of::<ProcessEntry32W>() as u32;

    if unsafe { Process32FirstW(snapshot, &mut entry) } != 0 {
        loop {
            let nul_pos = entry
                .sz_exe_file
                .iter()
                .position(|&u| u == 0)
                .unwrap_or(entry.sz_exe_file.len());
            let exe = String::from_utf16_lossy(&entry.sz_exe_file[..nul_pos]);
            entries.push((entry.th32_process_id, entry.th32_parent_process_id, exe));
            if unsafe { Process32NextW(snapshot, &mut entry) } == 0 {
                break;
            }
        }
    }
    unsafe {
        let _ = CloseHandle(snapshot);
    }

    let mut visited = HashSet::from([root_pid]);
    let mut queue = VecDeque::from([(root_pid, 0u8)]);
    let mut has_non_console_child = false;

    while let Some((parent, depth)) = queue.pop_front() {
        if depth >= 4 {
            continue;
        }
        for (pid, ppid, exe) in &entries {
            if *ppid != parent || !visited.insert(*pid) {
                continue;
            }
            let lower = exe.to_ascii_lowercase();
            if lower == "conhost.exe" || lower == "openconsole.exe" {
                continue;
            }
            has_non_console_child = true;
            if crate::tools::is_ai_cli_cmdline(&lower) {
                return true;
            }
            queue.push_back((*pid, depth + 1));
        }
    }

    launched_ai_cli && has_non_console_child
}

fn session_is_ai_cli(session: &PtySession, launched_ai_cli: bool) -> bool {
    #[cfg(target_os = "linux")]
    {
        linux_session_is_ai_cli(session, launched_ai_cli)
    }
    #[cfg(all(unix, not(target_os = "linux")))]
    {
        session_has_foreground_child(session) && launched_ai_cli
    }
    #[cfg(windows)]
    {
        windows_session_is_ai_cli(session.pid, launched_ai_cli)
    }
}

fn format_copy_payload(text: String, is_cli: bool) -> String {
    if is_cli {
        crate::tools::sanitize_cli_copy_text(&text)
    } else {
        text
    }
}

#[tauri::command]
pub async fn pty_copy_text(
    state: State<'_, PtyManager>,
    id: String,
    text: String,
    cli_hint: bool,
    launched_ai_cli: bool,
) -> Result<String, String> {
    if text.is_empty() {
        return Ok(String::new());
    }

    let session_cli = state
        .sessions
        .lock()
        .ok()
        .and_then(|map| map.get(&id).map(|s| session_is_ai_cli(s, launched_ai_cli)))
        .unwrap_or(false);

    let is_cli = cli_hint || session_cli || crate::tools::selection_has_ai_cli_markers(&text);
    let final_text = format_copy_payload(text, is_cli);
    if final_text.is_empty() {
        return Ok(String::new());
    }

    let to_copy = final_text.clone();
    tauri::async_runtime::spawn_blocking(move || crate::tools::clipboard_write_text_sync(to_copy))
        .await
        .map_err(|e| format!("copy task failed: {e}"))??;
    Ok(final_text)
}

#[tauri::command]
pub async fn pty_paste(
    state: State<'_, PtyManager>,
    id: String,
    is_tui: bool,
    bracketed: bool,
) -> Result<String, String> {
    let manager = state.inner().clone();
    let (interactive_cli, shell_pid) = {
        let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
        let session = sessions
            .get(&id)
            .ok_or_else(|| format!("unknown pty session: {id}"))?;
        (
            is_tui || session_has_foreground_child(session),
            session.pid,
        )
    };

    tauri::async_runtime::spawn_blocking(move || {
        match crate::tools::read_clipboard_for_paste(interactive_cli, shell_pid)? {
            crate::tools::ClipboardPasteAction::SendCtrlV => {
                send_to_session(&manager, &id, vec![0x16])?;
                Ok("cli_image".to_string())
            }
            crate::tools::ClipboardPasteAction::PasteText(raw) => {
                let sanitized = crate::tools::sanitize_paste_text(&raw);
                if sanitized.is_empty() {
                    return Ok("empty".to_string());
                }
                let payload = if bracketed {
                    format!("\x1b[200~{sanitized}\x1b[201~")
                } else {
                    sanitized
                };
                send_to_session(&manager, &id, payload.into_bytes())?;
                Ok("text".to_string())
            }
            crate::tools::ClipboardPasteAction::Empty => Ok("empty".to_string()),
        }
    })
    .await
    .map_err(|e| format!("paste task failed: {e}"))?
}

pub fn format_shell_cd_command(shell_cmd: &str, dir: &str) -> String {
    let name = shell_cmd
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(shell_cmd)
        .to_ascii_lowercase();
    if name == "cmd" || name == "cmd.exe" {
        format!("\x1bcd /d \"{}\"\r", dir.replace('"', ""))
    } else if name.contains("pwsh") || name.contains("powershell") {
        format!("\x1bSet-Location -LiteralPath '{}'\r", dir.replace('\'', "''"))
    } else if name == "nu" || name == "nu.exe" || name == "nushell" {
        format!("\x15cd '{}'\r", dir.replace('\'', "''"))
    } else {
        format!("\x15cd -- '{}'\r", dir.replace('\'', "'\\''"))
    }
}

#[tauri::command]
pub async fn pty_jump_dir(
    state: State<'_, PtyManager>,
    id: String,
    dir: String,
    is_tui: bool,
    bracketed: bool,
) -> Result<String, String> {
    let clean = crate::tools::sanitize_paste_text(&dir);
    if clean.is_empty() {
        return Ok("empty".to_string());
    }

    let manager = state.inner().clone();
    let (interactive_cli, shell_cmd, osc_cwd) = {
        let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
        let session = sessions
            .get(&id)
            .ok_or_else(|| format!("unknown pty session: {id}"))?;
        (
            is_tui || session_has_foreground_child(session),
            session.shell_cmd.clone(),
            Arc::clone(&session.osc_cwd),
        )
    };

    if interactive_cli {
        let formatted = crate::tools::format_paste_path(&clean);
        let payload = if bracketed {
            format!("\x1b[200~{formatted}\x1b[201~")
        } else {
            formatted
        };
        send_to_session(&manager, &id, payload.into_bytes())?;
        Ok("inserted".to_string())
    } else {
        if let Ok(mut guard) = osc_cwd.lock() {
            *guard = Some(clean.clone());
        }
        let cmd = format_shell_cd_command(&shell_cmd, &clean);
        tauri::async_runtime::spawn_blocking(move || {
            send_to_session(&manager, &id, cmd.into_bytes())?;
            if let Some(zbin) = crate::tools::resolve_tool_binary("zoxide") {
                let mut zcmd = std::process::Command::new(zbin);
                zcmd.args(["add", &clean]);
                let _ = crate::proc_util::run_with_timeout(
                    zcmd,
                    std::time::Duration::from_millis(1500),
                    4096,
                );
            }
            Ok::<(), String>(())
        })
        .await
        .map_err(|e| format!("jump_dir task failed: {e}"))??;
        Ok("jumped".to_string())
    }
}

#[tauri::command]
pub async fn pty_restart(
    app: AppHandle,
    state: State<'_, PtyManager>,
    id: String,
    rows: u16,
    cols: u16,
    shell: Option<String>,
    cwd: Option<String>,
) -> Result<(), String> {
    let manager = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let old = manager
            .sessions
            .lock()
            .map_err(|e| e.to_string())?
            .remove(&id);
        let saved_cwd = old.and_then(|old| {
            let cwd_copy = old.osc_cwd.lock().ok().and_then(|g| g.clone());
            terminate_pty_session(old, false);
            cwd_copy
        });
        pty_spawn_sync(app, &manager, id, rows, cols, shell, cwd.or(saved_cwd))
    })
    .await
    .map_err(|e| format!("restart task failed: {e}"))?
}

#[tauri::command]
pub fn force_quit_app(state: State<'_, PtyManager>) {
    state.kill_all();
    std::process::exit(0);
}

#[tauri::command]
pub fn pty_resize(
    state: State<'_, PtyManager>,
    id: String,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    let mut sessions = state.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions
        .get_mut(&id)
        .ok_or_else(|| format!("unknown pty session: {id}"))?;
    let Some(next) = resize_decision(session.last_size, rows, cols) else {
        return Ok(());
    };
    session
        .master
        .resize(PtySize {
            rows: next.0,
            cols: next.1,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("resize failed: {e}"))?;
    session.last_size = next;
    Ok(())
}

#[tauri::command]
pub async fn pty_kill(state: State<'_, PtyManager>, id: String) -> Result<(), String> {
    let manager = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let removed = manager
            .sessions
            .lock()
            .map_err(|e| e.to_string())?
            .remove(&id);
        if let Some(session) = removed {
            terminate_pty_session(session, false);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("kill task failed: {e}"))?
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct PaneRuntimeMeta {
    pub cwd: Option<String>,
    pub fg_process: Option<String>,
}

fn normalize_binary_token(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_matches(|c| c == '"' || c == '\'' || c == '(' || c == ')')
        .trim_start_matches('-');
    if trimmed.is_empty() {
        return None;
    }
    let base = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
    let lower = base.to_ascii_lowercase();
    let stripped = lower
        .strip_suffix(".exe")
        .or_else(|| lower.strip_suffix(".cmd"))
        .or_else(|| lower.strip_suffix(".bat"))
        .or_else(|| lower.strip_suffix(".ps1"))
        .unwrap_or(&lower);
    if stripped.is_empty() {
        None
    } else {
        Some(stripped.to_string())
    }
}

fn is_shell_binary(name: &str) -> bool {
    matches!(
        name,
        "sh" | "bash"
            | "zsh"
            | "fish"
            | "dash"
            | "ash"
            | "ksh"
            | "csh"
            | "tcsh"
            | "nu"
            | "nushell"
            | "pwsh"
            | "powershell"
            | "cmd"
            | "conhost"
            | "openconsole"
    )
}

fn is_wrapper_binary(name: &str) -> bool {
    matches!(
        name,
        "env" | "sudo" | "doas" | "node" | "nodejs" | "bun" | "deno" | "npx" | "pnpx" | "python"
            | "python3" | "py" | "uv" | "uvx" | "ruby" | "perl"
    )
}

fn extract_known_harness_from_arg(arg: &str) -> Option<&'static str> {
    let lower = arg.to_ascii_lowercase();
    if lower.contains("antigravity") {
        return Some("antigravity");
    }
    if lower.contains("claude-code") || lower.contains("@anthropic-ai/claude") {
        return Some("claude");
    }
    if lower.contains("codex") {
        return Some("codex");
    }
    if lower.contains("gemini-cli") || lower.contains("@google/gemini") {
        return Some("gemini");
    }
    if lower.contains("opencode") {
        return Some("opencode");
    }
    if lower.contains("aider") {
        return Some("aider");
    }
    if lower.contains("qwen-code") {
        return Some("qwen-code");
    }
    None
}

pub fn extract_process_program_token(
    comm: &str,
    cmdline_args: &[&str],
    shell_cmd: &str,
) -> Option<String> {
    let shell_name = normalize_binary_token(shell_cmd);
    let comm_tok = normalize_binary_token(comm);
    let argv0_tok = cmdline_args.first().and_then(|a| normalize_binary_token(a));
    let primary = comm_tok.or(argv0_tok.clone())?;

    if shell_name.as_deref() == Some(primary.as_str()) || is_shell_binary(&primary) {
        return None;
    }

    if is_wrapper_binary(&primary) {
        let mut iter = cmdline_args.iter().skip(1).peekable();
        while let Some(arg) = iter.next() {
            let trimmed = arg.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed == "-m" {
                if let Some(module_arg) = iter.next() {
                    if let Some(mod_tok) = normalize_binary_token(module_arg) {
                        if !is_shell_binary(&mod_tok) {
                            return Some(mod_tok);
                        }
                    }
                }
                continue;
            }
            if trimmed.starts_with('-') || trimmed.contains('=') {
                continue;
            }
            if let Some(harness) = extract_known_harness_from_arg(trimmed) {
                return Some(harness.to_string());
            }
            if let Some(tok) = normalize_binary_token(trimmed) {
                if !is_shell_binary(&tok)
                    && !matches!(tok.as_str(), "cli.js" | "index.js" | "main.js" | "bin.js")
                {
                    let clean = tok
                        .strip_suffix(".js")
                        .or_else(|| tok.strip_suffix(".mjs"))
                        .or_else(|| tok.strip_suffix(".cjs"))
                        .or_else(|| tok.strip_suffix(".py"))
                        .unwrap_or(&tok);
                    if !clean.is_empty() && !is_wrapper_binary(clean) {
                        return Some(clean.to_string());
                    }
                }
            }
        }
        if matches!(primary.as_str(), "env" | "sudo" | "doas") {
            return None;
        }
        return Some(primary);
    }

    if let Some(first_arg) = cmdline_args.first() {
        if let Some(harness) = extract_known_harness_from_arg(first_arg) {
            return Some(harness.to_string());
        }
    }

    Some(primary)
}

#[cfg(target_os = "linux")]
fn linux_read_proc_program_token(pid: u32, shell_cmd: &str) -> Option<String> {
    let comm = std::fs::read_to_string(format!("/proc/{pid}/comm"))
        .unwrap_or_default()
        .trim()
        .to_string();
    let mut raw_cmdline = Vec::with_capacity(256);
    if let Ok(file) = std::fs::File::open(format!("/proc/{pid}/cmdline")) {
        use std::io::Read;
        let _ = file.take(8192).read_to_end(&mut raw_cmdline);
    }
    let decoded = String::from_utf8_lossy(&raw_cmdline);
    let args: Vec<&str> = decoded.split('\0').filter(|s| !s.is_empty()).collect();
    if comm.is_empty() && args.is_empty() {
        return None;
    }
    extract_process_program_token(&comm, &args, shell_cmd)
}

#[cfg(target_os = "linux")]
fn resolve_fg_process_linux(
    pid: Option<u32>,
    master_fg_pgid: Option<u32>,
    shell_cmd: &str,
) -> Option<String> {
    let fg_pgid = master_fg_pgid.or_else(|| {
        let p = pid?;
        let stat = std::fs::read_to_string(format!("/proc/{p}/stat")).ok()?;
        let (_, rest) = stat.rsplit_once(')')?;
        let tpgid = rest.split_whitespace().nth(5)?.parse::<i32>().ok()?;
        (tpgid > 1).then_some(tpgid as u32)
    })?;
    if Some(fg_pgid) == pid {
        return None;
    }
    let leader_tok = linux_read_proc_program_token(fg_pgid, shell_cmd);
    let needs_child_check = leader_tok
        .as_deref()
        .map(|t| is_wrapper_binary(t) || is_shell_binary(t))
        .unwrap_or(true);
    if needs_child_check {
        if let Ok(children) =
            std::fs::read_to_string(format!("/proc/{fg_pgid}/task/{fg_pgid}/children"))
        {
            for child_pid in children
                .split_whitespace()
                .filter_map(|s| s.parse::<u32>().ok())
                .take(4)
            {
                if let Some(child_tok) = linux_read_proc_program_token(child_pid, shell_cmd) {
                    if !is_wrapper_binary(&child_tok) {
                        return Some(child_tok);
                    }
                }
            }
        }
    }
    leader_tok
}

#[cfg(windows)]
fn snapshot_windows_process_table() -> Vec<(u32, u32, String)> {
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    extern "system" {
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> *mut c_void;
        fn Process32FirstW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: *mut c_void, lppe: *mut ProcessEntry32W) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot.is_null() || snapshot.addr() == usize::MAX {
        return Vec::new();
    }

    let mut entries: Vec<(u32, u32, String)> = Vec::new();
    let mut entry: ProcessEntry32W = unsafe { zeroed() };
    entry.dw_size = size_of::<ProcessEntry32W>() as u32;

    if unsafe { Process32FirstW(snapshot, &mut entry) } != 0 {
        loop {
            let nul_pos = entry
                .sz_exe_file
                .iter()
                .position(|&u| u == 0)
                .unwrap_or(entry.sz_exe_file.len());
            let exe = String::from_utf16_lossy(&entry.sz_exe_file[..nul_pos]);
            entries.push((entry.th32_process_id, entry.th32_parent_process_id, exe));
            if unsafe { Process32NextW(snapshot, &mut entry) } == 0 {
                break;
            }
        }
    }
    unsafe {
        let _ = CloseHandle(snapshot);
    }
    entries
}

#[cfg(windows)]
fn resolve_fg_process_windows(
    shell_pid: Option<u32>,
    shell_cmd: &str,
    entries: &[(u32, u32, String)],
) -> Option<String> {
    use std::collections::{HashSet, VecDeque};

    let root_pid = shell_pid?;
    let mut visited = HashSet::from([root_pid]);
    let mut queue = VecDeque::from([(root_pid, 0u8)]);
    let mut deepest: Option<String> = None;

    while let Some((parent, depth)) = queue.pop_front() {
        if depth >= 4 {
            continue;
        }
        for (pid, ppid, exe) in entries {
            if *ppid != parent || !visited.insert(*pid) {
                continue;
            }
            let lower = exe.to_ascii_lowercase();
            if lower == "conhost.exe" || lower == "openconsole.exe" {
                continue;
            }
            if let Some(tok) = extract_process_program_token(exe, &[exe.as_str()], shell_cmd) {
                if !is_wrapper_binary(&tok) || deepest.is_none() {
                    deepest = Some(tok);
                }
            }
            queue.push_back((*pid, depth + 1));
        }
    }
    deepest
}

const MAX_META_QUERY_IDS: usize = 64;

fn normalize_meta_query_ids(ids: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::with_capacity(ids.len().min(MAX_META_QUERY_IDS));
    let mut out = Vec::with_capacity(ids.len().min(MAX_META_QUERY_IDS));
    for id in ids {
        if out.len() >= MAX_META_QUERY_IDS {
            break;
        }
        if seen.insert(id.clone()) {
            out.push(id);
        }
    }
    out
}

#[tauri::command]
pub async fn pty_get_pane_meta(
    state: State<'_, PtyManager>,
    ids: Vec<String>,
) -> Result<HashMap<String, PaneRuntimeMeta>, String> {
    let unique_ids = normalize_meta_query_ids(ids);
    let snapshots: Vec<_> = {
        let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
        unique_ids
            .into_iter()
            .filter_map(|id| {
                sessions.get(&id).map(|s| {
                    #[cfg(target_os = "linux")]
                    let master_fg = s
                        .master
                        .process_group_leader()
                        .filter(|&pgid| pgid > 1)
                        .and_then(|pgid| u32::try_from(pgid).ok());
                    #[cfg(not(target_os = "linux"))]
                    let master_fg: Option<u32> = None;
                    (
                        id,
                        s.pid,
                        master_fg,
                        Arc::clone(&s.osc_cwd),
                        s.shell_cmd.clone(),
                    )
                })
            })
            .collect()
    };

    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        let win_procs = snapshot_windows_process_table();

        let mut result = HashMap::new();
        for (id, pid, master_fg, osc_cwd, shell_cmd) in snapshots {
            let cwd =
                resolve_cwd_from_sources(pid, &osc_cwd).map(|d| d.to_string_lossy().into_owned());
            #[cfg(target_os = "linux")]
            let fg_process = resolve_fg_process_linux(pid, master_fg, &shell_cmd);
            #[cfg(windows)]
            let fg_process = {
                let _ = master_fg;
                resolve_fg_process_windows(pid, &shell_cmd, &win_procs)
            };
            #[cfg(all(unix, not(target_os = "linux")))]
            let fg_process: Option<String> = {
                let _ = (master_fg, &shell_cmd);
                None
            };
            if cwd.is_some() || fg_process.is_some() {
                result.insert(id, PaneRuntimeMeta { cwd, fg_process });
            }
        }
        result
    })
    .await
    .map_err(|e| format!("pane meta snapshot failed: {e}"))
}

#[tauri::command]
pub async fn pty_get_cwds(
    state: State<'_, PtyManager>,
    ids: Vec<String>,
) -> Result<HashMap<String, String>, String> {
    let unique_ids = normalize_meta_query_ids(ids);
    let snapshots: Vec<_> = {
        let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
        unique_ids
            .into_iter()
            .filter_map(|id| {
                sessions
                    .get(&id)
                    .map(|s| (id, s.pid, Arc::clone(&s.osc_cwd)))
            })
            .collect()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut result = HashMap::new();
        for (id, pid, osc_cwd) in snapshots {
            if let Some(dir) = resolve_cwd_from_sources(pid, &osc_cwd) {
                result.insert(id, dir.to_string_lossy().into_owned());
            }
        }
        result
    })
    .await
    .map_err(|e| format!("cwd snapshot failed: {e}"))
}

#[tauri::command]
pub fn get_home_dir() -> Option<String> {
    dirs::home_dir().map(|p| p.to_string_lossy().into_owned())
}

fn find_osc_end(s: &str) -> Option<usize> {
    match (s.find('\x07'), s.find("\x1b\\")) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).ok()
}

pub fn extract_osc_cwd(text: &str) -> Option<String> {
    const OSC99_PREFIX: &str = "\x1b]9;9;";
    const OSC7_PREFIX: &str = "\x1b]7;file://";

    let pos99 = text.rfind(OSC99_PREFIX);
    let pos7 = text.rfind(OSC7_PREFIX);

    let use_99 = match (pos99, pos7) {
        (Some(a), Some(b)) => a > b,
        (Some(_), None) => true,
        (None, Some(_)) => false,
        (None, None) => return None,
    };

    if use_99 {
        let start = pos99? + OSC99_PREFIX.len();
        let rest = &text[start..];
        let end = find_osc_end(rest)?;
        let raw = rest[..end].trim();
        let path = raw
            .strip_prefix('"')
            .and_then(|s| s.strip_suffix('"'))
            .unwrap_or(raw);
        if path.is_empty() {
            None
        } else {
            Some(path.to_string())
        }
    } else {
        let start = pos7? + OSC7_PREFIX.len();
        let rest = &text[start..];
        let end = find_osc_end(rest)?;
        let raw_url = &rest[..end];
        let slash_idx = raw_url.find('/')?;
        let decoded = percent_decode(&raw_url[slash_idx..])?;
        let b = decoded.as_bytes();
        let path = if b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':' {
            &decoded[1..]
        } else {
            decoded.as_str()
        };
        if path.is_empty() {
            None
        } else {
            Some(path.to_string())
        }
    }
}

fn decode_utf8_owned(pending: &mut Vec<u8>, bytes: Vec<u8>) -> String {
    if pending.is_empty() {
        match String::from_utf8(bytes) {
            Ok(s) => return s,
            Err(err) => return decode_utf8_chunk(pending, err.as_bytes()),
        }
    }
    decode_utf8_chunk(pending, &bytes)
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

    struct SharedSink(Arc<Mutex<Vec<u8>>>);

    impl Write for SharedSink {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn decode_utf8_owned_fast_path_and_split_carry() {
        let mut pending = Vec::new();
        assert_eq!(decode_utf8_owned(&mut pending, b"plain".to_vec()), "plain");
        assert_eq!(decode_utf8_owned(&mut pending, "é🚀".as_bytes().to_vec()), "é🚀");
        let rocket = "🚀".as_bytes();
        assert_eq!(decode_utf8_owned(&mut pending, [b"a", &rocket[..2]].concat()), "a");
        assert_eq!(decode_utf8_owned(&mut pending, rocket[2..].to_vec()), "🚀");
        assert!(pending.is_empty());
    }

    #[test]
    fn ordered_pty_writer_preserves_fifo_across_chunked_pastes_and_keystrokes() {
        let out = Arc::new(Mutex::new(Vec::new()));
        let tx = spawn_ordered_pty_writer(Box::new(SharedSink(Arc::clone(&out)))).unwrap();

        let paste: Vec<u8> = (0..10_240usize).map(|i| b'A' + (i % 26) as u8).collect();
        tx.send(paste.clone()).unwrap();
        let keys = b"0123456789".to_vec();
        let key_tx = tx.clone();
        let key_bytes = keys.clone();
        thread::spawn(move || {
            for b in key_bytes {
                key_tx.send(vec![b]).unwrap();
            }
        })
        .join()
        .unwrap();
        drop(tx);

        let expected: Vec<u8> = paste.into_iter().chain(keys).collect();
        let deadline = Instant::now() + Duration::from_secs(5);
        while out.lock().unwrap().len() < expected.len() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
        assert!(*out.lock().unwrap() == expected, "pty bytes interleaved or lost");
    }

    #[test]
    fn resize_decision_skips_when_size_unchanged() {
        assert_eq!(resize_decision((80, 24), 80, 24), None);
    }

    #[test]
    fn resize_decision_returns_next_when_size_changed() {
        assert_eq!(resize_decision((80, 24), 100, 40), Some((100, 40)));
    }

    #[test]
    fn resize_decision_clamps_zero_dimensions_to_one() {
        assert_eq!(resize_decision((80, 24), 0, 0), Some((1, 1)));
        assert_eq!(resize_decision((1, 1), 0, 0), None);
    }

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

    #[test]
    fn extracts_osc_9_9_cwd_with_bel_and_st() {
        assert_eq!(
            extract_osc_cwd("prompt \x1b]9;9;C:\\Users\\dev\\project\x07$ "),
            Some("C:\\Users\\dev\\project".to_string())
        );
        assert_eq!(
            extract_osc_cwd("\x1b]9;9;\"D:\\My Repo\"\x1b\\"),
            Some("D:\\My Repo".to_string())
        );
    }

    #[test]
    fn extracts_osc_7_cwd_and_decodes_paths() {
        assert_eq!(
            extract_osc_cwd("\x1b]7;file://localhost/home/user/my%20repo\x07"),
            Some("/home/user/my repo".to_string())
        );
        assert_eq!(
            extract_osc_cwd("\x1b]7;file:///C:/Users/dev/project\x1b\\"),
            Some("C:/Users/dev/project".to_string())
        );
    }

    #[test]
    fn extracts_last_osc_cwd_when_multiple_present() {
        let text = "\x1b]7;file://localhost/tmp/first\x07output\x1b]9;9;/tmp/second\x07";
        assert_eq!(extract_osc_cwd(text), Some("/tmp/second".to_string()));
    }

    #[test]
    fn formats_shell_cd_commands_by_shell_type() {
        assert_eq!(
            format_shell_cd_command("C:\\Windows\\System32\\cmd.exe", "C:\\My \"Dir\""),
            "\x1bcd /d \"C:\\My Dir\"\r"
        );
        assert_eq!(
            format_shell_cd_command("/usr/bin/pwsh", "/tmp/it's here"),
            "\x1bSet-Location -LiteralPath '/tmp/it''s here'\r"
        );
        assert_eq!(
            format_shell_cd_command("powershell.exe", "D:\\O'Brien"),
            "\x1bSet-Location -LiteralPath 'D:\\O''Brien'\r"
        );
        assert_eq!(
            format_shell_cd_command("/usr/bin/nu", "/tmp/it's"),
            "\x15cd '/tmp/it''s'\r"
        );
        assert_eq!(
            format_shell_cd_command("/bin/bash", "/tmp/it's here"),
            "\x15cd -- '/tmp/it'\\''s here'\r"
        );
    }

    #[test]
    fn filters_unsafe_and_self_pgids_including_six_digit_pids() {
        assert_eq!(valid_target_pgids(Some(-1), Some(1), 5000, 5001), Vec::<i32>::new());
        assert_eq!(valid_target_pgids(Some(0), None, 5000, 5001), Vec::<i32>::new());
        assert_eq!(valid_target_pgids(Some(5000), Some(5001), 5000, 5001), Vec::<i32>::new());
        assert_eq!(
            valid_target_pgids(Some(117_793), Some(117_793), 5000, 5001),
            vec![117_793]
        );
        assert_eq!(
            valid_target_pgids(Some(132_150), Some(117_793), 5000, 5001),
            vec![132_150, 117_793]
        );
    }

    #[cfg(unix)]
    #[test]
    fn terminates_spawned_pty_without_signaling_caller_pgid() {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .unwrap();
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.args(["-c", "sleep 30"]);
        let child = pair.slave.spawn_command(cmd).unwrap();
        let pid = child.process_id();
        drop(pair.slave);
        let writer = pair.master.take_writer().unwrap();

        let session = PtySession {
            master: pair.master,
            write_tx: spawn_ordered_pty_writer(writer).unwrap(),
            child,
            pid,
            osc_cwd: Arc::new(Mutex::new(None)),
            shell_cmd: "/bin/sh".to_string(),
            last_size: (24, 80),
        };
        terminate_pty_session(session, true);
    }

    #[test]
    fn format_copy_payload_keeps_plain_terminal_verbatim_and_sanitizes_cli() {
        let plain = "  echo first  \n    echo second   \n  echo third\n";
        assert_eq!(format_copy_payload(plain.to_string(), false), plain);

        let cli = "  ● Ran 2 commands (ctrl+o to expand)   \n    finished cleanly   \n";
        assert_eq!(
            format_copy_payload(cli.to_string(), true),
            "● Ran 2 commands\nfinished cleanly"
        );
    }

    #[test]
    fn burst_window_scales_with_display_refresh_rate() {
        assert_eq!(burst_window_for_refresh_hz(60), Duration::from_millis(3));
        assert_eq!(burst_window_for_refresh_hz(90), Duration::from_millis(2));
        assert_eq!(burst_window_for_refresh_hz(120), Duration::from_millis(1));
        assert_eq!(burst_window_for_refresh_hz(144), Duration::from_millis(1));
        assert_eq!(burst_window_for_refresh_hz(240), Duration::from_millis(1));
        assert_eq!(burst_window_for_refresh_hz(0), Duration::from_millis(4));
    }

    #[test]
    fn validates_pty_session_ids() {
        assert!(validate_pty_session_id("pane-1_abc").is_ok());
        assert!(validate_pty_session_id("").is_err());
        assert!(validate_pty_session_id("pane\n1").is_err());
        assert!(validate_pty_session_id("pane 1").is_err());
        assert!(validate_pty_session_id(&"a".repeat(129)).is_err());
    }

    #[test]
    fn validates_windows_target_pids() {
        assert_eq!(is_valid_windows_target_pid(None, 4000), None);
        assert_eq!(is_valid_windows_target_pid(Some(0), 4000), None);
        assert_eq!(is_valid_windows_target_pid(Some(4), 4000), None);
        assert_eq!(is_valid_windows_target_pid(Some(4000), 4000), None);
        assert_eq!(is_valid_windows_target_pid(Some(4004), 4000), Some(4004));
    }

    #[test]
    fn extracts_foreground_program_tokens_for_direct_wrappers_and_shells() {
        assert_eq!(
            extract_process_program_token("nano", &["nano", "README.md"], "/bin/bash"),
            Some("nano".to_string())
        );
        assert_eq!(
            extract_process_program_token("nvim", &["nvim", "src/App.tsx"], "/bin/zsh"),
            Some("nvim".to_string())
        );
        assert_eq!(
            extract_process_program_token("htop", &["htop"], "/bin/bash"),
            Some("htop".to_string())
        );
        assert_eq!(
            extract_process_program_token(
                "node",
                &["node", "/home/user/.local/bin/agy", "--help"],
                "/bin/bash"
            ),
            Some("agy".to_string())
        );
        assert_eq!(
            extract_process_program_token(
                "node",
                &[
                    "node",
                    "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"
                ],
                "/bin/bash"
            ),
            Some("claude".to_string())
        );
        assert_eq!(
            extract_process_program_token("python3", &["python3", "-m", "aider"], "/bin/zsh"),
            Some("aider".to_string())
        );
        assert_eq!(
            extract_process_program_token("bash", &["-bash"], "/bin/bash"),
            None
        );
        assert_eq!(
            extract_process_program_token("-zsh", &["-zsh"], "/bin/zsh"),
            None
        );
        assert_eq!(
            extract_process_program_token("pwsh.exe", &["pwsh.exe"], "pwsh.exe"),
            None
        );
    }

    #[test]
    fn normalizes_meta_query_ids_deduped_and_capped() {
        let mut raw = Vec::new();
        for i in 0..80 {
            raw.push(format!("pane-{i}"));
            raw.push(format!("pane-{i}"));
        }
        let normalized = normalize_meta_query_ids(raw);
        assert_eq!(normalized.len(), MAX_META_QUERY_IDS);
        assert_eq!(normalized[0], "pane-0");
        assert_eq!(normalized[63], "pane-63");
    }

    #[cfg(windows)]
    #[test]
    fn windows_toolhelp_snapshot_returns_false_for_idle_pid() {
        assert!(!windows_session_is_ai_cli(Some(u32::MAX), true));
    }
}
