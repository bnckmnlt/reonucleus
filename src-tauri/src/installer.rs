use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};
use tauri::Emitter;

const MAX_TUI_LOGS: usize = 28;
const EMIT_THROTTLE: Duration = Duration::from_millis(95);
const PULL_STALL_TIMEOUT: Duration = Duration::from_secs(12);
const CANCELLED_ERR: &str = "Cancelled by user";

#[derive(Serialize, Clone, Default)]
pub struct ToolInstallItemResult {
    pub id: String,
    pub name: String,
    pub success: bool,
    pub message: String,
}

#[derive(Serialize, Clone, Default)]
pub struct ToolInstallProgressPayload {
    pub active: bool,
    pub current_id: Option<String>,
    pub current_name: Option<String>,
    pub step: String,
    pub completed: usize,
    pub total: usize,
    pub queue: Vec<String>,
    pub percent: Option<f32>,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub speed_bps: u64,
    pub elapsed_ms: u64,
    pub logs: Vec<String>,
    pub results: Vec<ToolInstallItemResult>,
}

static INSTALL_STATE: Mutex<Option<ToolInstallProgressPayload>> = Mutex::new(None);
static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);
static CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);

fn is_cancelled() -> bool {
    CANCEL_REQUESTED.load(Ordering::Relaxed)
}

fn format_ms_stamp(ms: u64) -> String {
    let mins = ms / 60_000;
    let secs = (ms % 60_000) / 1000;
    let tenths = (ms % 1000) / 100;
    format!("{mins:02}:{secs:02}.{tenths}")
}

fn create_private_dir_all(dir: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(dir) {
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Refusing to use symlinked directory {}",
                dir.display()
            ));
        }
    }
    fs::create_dir_all(dir)
        .map_err(|e| format!("Failed to create directory {}: {e}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("Failed to secure permissions on {}: {e}", dir.display()))?;
    }
    Ok(())
}

pub(crate) struct TempDirGuard(PathBuf);

impl TempDirGuard {
    pub(crate) fn create() -> Result<Self, String> {
        let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "reonucleus-install-{}-{seq}",
            std::process::id()
        ));
        create_private_dir_all(&dir)?;
        Ok(Self(dir))
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct RunContext {
    app: tauri::AppHandle,
    started: Instant,
}

impl RunContext {
    fn elapsed_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }

    fn format_stamp(&self) -> String {
        format_ms_stamp(self.elapsed_ms())
    }

    fn update_and_emit<F>(&self, mutate: F) -> ToolInstallProgressPayload
    where
        F: FnOnce(&mut ToolInstallProgressPayload),
    {
        let elapsed = self.elapsed_ms();
        let snapshot = {
            let mut guard = match INSTALL_STATE.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            let state = guard.get_or_insert_with(ToolInstallProgressPayload::default);
            state.elapsed_ms = elapsed;
            mutate(state);
            state.clone()
        };
        let _ = self.app.emit("tool-install-progress", &snapshot);
        snapshot
    }

    fn emit_step(&self, step: impl Into<String>, log_line: Option<&str>) {
        let step_str = step.into();
        let formatted_log = log_line.map(|l| format!("{}  {l}", self.format_stamp()));
        self.update_and_emit(|s| {
            s.step = step_str;
            s.percent = None;
            s.bytes_done = 0;
            s.bytes_total = 0;
            s.speed_bps = 0;
            if let Some(entry) = formatted_log {
                push_bounded_log(&mut s.logs, entry);
            }
        });
    }

    fn emit_log(&self, line: impl AsRef<str>) {
        let entry = format!("{}  {}", self.format_stamp(), line.as_ref());
        self.update_and_emit(|s| {
            push_bounded_log(&mut s.logs, entry);
        });
    }

    fn emit_transfer(&self, step: Option<&str>, done: u64, total: u64, speed_bps: u64) {
        let pct = compute_percent(done, total);
        self.update_and_emit(|s| {
            if let Some(st) = step {
                s.step = st.to_string();
            }
            s.bytes_done = done;
            s.bytes_total = total;
            s.speed_bps = speed_bps;
            s.percent = pct;
        });
    }
}

fn push_bounded_log(logs: &mut Vec<String>, entry: String) {
    if logs.len() >= MAX_TUI_LOGS {
        let overflow = logs.len() + 1 - MAX_TUI_LOGS;
        logs.drain(0..overflow);
    }
    logs.push(entry);
}

fn compute_percent(done: u64, total: u64) -> Option<f32> {
    if total == 0 {
        None
    } else {
        Some(((done as f64 / total as f64) * 100.0).clamp(0.0, 100.0) as f32)
    }
}

fn current_snapshot() -> ToolInstallProgressPayload {
    INSTALL_STATE
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_default()
}

pub fn tool_display_name(id: &str) -> &'static str {
    match id {
        "ollama" => "Ollama + Qwen3 1.7B",
        "starship" => "Starship Prompt",
        "zoxide" => "Zoxide (zi)",
        "fzf" => "fzf",
        "claude" => "Claude Code CLI",
        _ => "Unknown Tool",
    }
}

fn cmd_error_detail(out: &crate::proc_util::CmdResult, fallback: &str) -> String {
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if !stderr.is_empty() {
        return stderr;
    }
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !stdout.is_empty() {
        return stdout;
    }
    fallback.to_string()
}

fn parse_last_content_length(raw_headers: &str) -> u64 {
    let mut found = 0u64;
    for line in raw_headers.lines() {
        let trimmed = line.trim();
        if trimmed.len() > 15 && trimmed[..15].eq_ignore_ascii_case("content-length:") {
            if let Ok(val) = trimmed[15..].trim().parse::<u64>() {
                if val > 0 {
                    found = val;
                }
            }
        }
    }
    found
}

fn probe_content_length(url: &str) -> u64 {
    let curl_bin = if cfg!(windows) { "curl.exe" } else { "curl" };
    for ipv4_only in [true, false] {
        let mut cmd = Command::new(curl_bin);
        if ipv4_only {
            cmd.arg("-4");
        }
        cmd.args([
            "-sIL",
            "--connect-timeout",
            "3",
            "--max-time",
            "5",
            "-A",
            "reonucleus-installer",
            url,
        ]);
        if let Ok(out) = crate::proc_util::run_with_timeout(cmd, Duration::from_secs(6), 32768) {
            if out.success {
                let len = parse_last_content_length(&String::from_utf8_lossy(&out.stdout));
                if len > 0 {
                    return len;
                }
            }
        }
    }
    0
}

fn read_capped_stderr<R: Read>(mut reader: R) -> Vec<u8> {
    let mut buf = Vec::new();
    let _ = reader.by_ref().take(16384).read_to_end(&mut buf);
    let mut discard = [0u8; 4096];
    while matches!(reader.read(&mut discard), Ok(n) if n > 0) {}
    buf
}

fn run_download_monitored<'a>(
    mut cmd: Command,
    dest: &Path,
    total_bytes: u64,
    timeout: Duration,
    check_cancel: Option<&dyn Fn() -> bool>,
    mut on_progress: Option<&mut (dyn FnMut(u64, u64, u64) + 'a)>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start download process: {e}"))?;

    let stderr_handle = child
        .stderr
        .take()
        .map(|err| thread::spawn(move || read_capped_stderr(err)));

    let deadline = Instant::now() + timeout;
    let mut last_emit = Instant::now() - EMIT_THROTTLE;
    let mut prev_bytes = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    let mut prev_sample_at = Instant::now();
    let mut smoothed_bps = 0u64;

    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if check_cancel.is_some_and(|f| f()) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(CANCELLED_ERR.to_string());
                }
                let now = Instant::now();
                if now >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("Download timed out".to_string());
                }
                if let Some(cb) = on_progress.as_deref_mut() {
                    if now.duration_since(last_emit) >= EMIT_THROTTLE {
                        let done = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
                        let dt = now.duration_since(prev_sample_at).as_secs_f64();
                        if dt >= 0.08 && done >= prev_bytes {
                            let inst = ((done - prev_bytes) as f64 / dt) as u64;
                            smoothed_bps = if smoothed_bps == 0 {
                                inst
                            } else {
                                (smoothed_bps * 7 + inst * 3) / 10
                            };
                            prev_bytes = done;
                            prev_sample_at = now;
                        }
                        cb(done, total_bytes, smoothed_bps);
                        last_emit = now;
                    }
                }
                thread::sleep(Duration::from_millis(45));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Failed waiting on download: {e}"));
            }
        }
    };

    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if status.success() && dest.is_file() {
        if let Some(cb) = on_progress {
            let final_len = fs::metadata(dest).map(|m| m.len()).unwrap_or(total_bytes);
            let final_total = total_bytes.max(final_len);
            cb(final_len, final_total, smoothed_bps);
        }
        Ok(())
    } else {
        let msg = String::from_utf8_lossy(&stderr).trim().to_string();
        Err(if msg.is_empty() {
            "Download failed".to_string()
        } else {
            msg
        })
    }
}

fn build_curl_download_cmd(
    ipv4_only: bool,
    resume: bool,
    dest_str: &str,
    url: &str,
) -> Command {
    let curl_bin = if cfg!(windows) { "curl.exe" } else { "curl" };
    let mut curl = Command::new(curl_bin);
    if ipv4_only {
        curl.arg("-4");
    }
    curl.args([
        "-fsSL",
        "--retry",
        "2",
        "--connect-timeout",
        "10",
        "--speed-limit",
        "16384",
        "--speed-time",
        "20",
        "-A",
        "reonucleus-installer",
    ]);
    if resume {
        curl.args(["-C", "-"]);
    }
    curl.args(["-o", dest_str, url]);
    curl
}

pub(crate) fn download_url_with_progress<'a>(
    url: &str,
    dest: &Path,
    known_total: u64,
    allow_resume: bool,
    timeout: Duration,
    check_cancel: Option<&dyn Fn() -> bool>,
    mut on_progress: Option<&mut (dyn FnMut(u64, u64, u64) + 'a)>,
) -> Result<(), String> {
    let cancelled = || check_cancel.is_some_and(|f| f());
    if cancelled() {
        return Err(CANCELLED_ERR.to_string());
    }
    let dest_str = dest
        .to_str()
        .ok_or_else(|| "Destination path is not valid UTF-8".to_string())?;
    let total_bytes = if known_total > 0 {
        known_total
    } else if on_progress.is_some() {
        probe_content_length(url)
    } else {
        0
    };

    if allow_resume {
        let existing_len = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
        if total_bytes > 0 && existing_len == total_bytes {
            if let Some(cb) = on_progress.as_deref_mut() {
                cb(existing_len, total_bytes, 0);
            }
            return Ok(());
        }
        if total_bytes > 0 && existing_len > total_bytes {
            let _ = fs::remove_file(dest);
        }
    } else {
        let _ = fs::remove_file(dest);
    }

    let initial_done = if allow_resume {
        fs::metadata(dest).map(|m| m.len()).unwrap_or(0)
    } else {
        0
    };
    if let Some(cb) = on_progress.as_deref_mut() {
        cb(initial_done, total_bytes, 0);
    }

    let mut last_err = String::new();
    for ipv4_only in [true, false] {
        if cancelled() {
            return Err(CANCELLED_ERR.to_string());
        }
        let has_partial = allow_resume
            && fs::metadata(dest).map(|m| m.len()).unwrap_or(0) > 0;
        let curl = build_curl_download_cmd(ipv4_only, has_partial, dest_str, url);
        match run_download_monitored(
            curl,
            dest,
            total_bytes,
            timeout,
            check_cancel,
            on_progress.as_deref_mut(),
        ) {
            Ok(()) => return Ok(()),
            Err(e) => {
                if cancelled() {
                    return Err(CANCELLED_ERR.to_string());
                }
                if !allow_resume {
                    let _ = fs::remove_file(dest);
                }
                last_err = e;
            }
        }
    }

    if cancelled() {
        return Err(CANCELLED_ERR.to_string());
    }

    #[cfg(unix)]
    {
        if !allow_resume {
            let _ = fs::remove_file(dest);
        }
        let mut wget = Command::new("wget");
        if allow_resume {
            wget.args(["-q", "-c", "-O", dest_str, url]);
        } else {
            wget.args(["-qO", dest_str, url]);
        }
        run_download_monitored(
            wget,
            dest,
            total_bytes,
            timeout,
            check_cancel,
            on_progress,
        )
        .map_err(|e| format!("Download failed (curl: {last_err}; wget: {e})"))
    }

    #[cfg(windows)]
    {
        let _ = fs::remove_file(dest);
        let mut ps = Command::new("powershell.exe");
        ps.args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -Headers @{'User-Agent'='reonucleus-installer'} -Uri $env:REO_URL -OutFile $env:REO_OUT",
        ])
        .env("REO_URL", url)
        .env("REO_OUT", dest_str);

        run_download_monitored(
            ps,
            dest,
            total_bytes,
            timeout,
            check_cancel,
            on_progress,
        )
        .map_err(|e| format!("Download failed (curl: {last_err}; PowerShell: {e})"))
    }
}

fn download_file_resumable(
    url: &str,
    dest: &Path,
    known_total: u64,
    allow_resume: bool,
    timeout: Duration,
    ctx: Option<&RunContext>,
) -> Result<(), String> {
    let mut emit = |done: u64, total: u64, speed_bps: u64| {
        if let Some(c) = ctx {
            c.emit_transfer(None, done, total, speed_bps);
        }
    };
    let cb: Option<&mut dyn FnMut(u64, u64, u64)> = if ctx.is_some() {
        Some(&mut emit)
    } else {
        None
    };
    download_url_with_progress(
        url,
        dest,
        known_total,
        allow_resume,
        timeout,
        Some(&is_cancelled),
        cb,
    )
}

fn download_file(
    url: &str,
    dest: &Path,
    timeout: Duration,
    ctx: Option<&RunContext>,
) -> Result<(), String> {
    download_file_resumable(url, dest, 0, false, timeout, ctx)
}

fn fetch_json_with_cancel(
    url: &str,
    check_cancel: Option<&dyn Fn() -> bool>,
) -> Result<serde_json::Value, String> {
    let temp = TempDirGuard::create()?;
    let json_path = temp.path().join("release.json");
    download_url_with_progress(
        url,
        &json_path,
        0,
        false,
        Duration::from_secs(60),
        check_cancel,
        None,
    )?;
    let raw = fs::read_to_string(&json_path)
        .map_err(|e| format!("Failed to read downloaded metadata: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Failed to parse release JSON: {e}"))
}

pub(crate) fn fetch_json_unconditional(url: &str) -> Result<serde_json::Value, String> {
    fetch_json_with_cancel(url, None)
}

fn fetch_json(url: &str) -> Result<serde_json::Value, String> {
    fetch_json_with_cancel(url, Some(&is_cancelled))
}

fn find_github_asset(
    release: &serde_json::Value,
    suffix: &str,
) -> Result<(String, Option<String>), String> {
    let assets = release
        .get("assets")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Release metadata missing assets".to_string())?;
    for asset in assets {
        if let Some(url) = asset.get("browser_download_url").and_then(|v| v.as_str()) {
            if url.starts_with("https://github.com/") && url.ends_with(suffix) {
                let sha256 = asset
                    .get("digest")
                    .and_then(|v| v.as_str())
                    .filter(|d| is_valid_sha256_digest(d))
                    .map(str::to_string);
                return Ok((url.to_string(), sha256));
            }
        }
    }
    Err(format!("No verified GitHub release asset matching '{suffix}'"))
}

fn verify_file_sha256_digest(
    path: &Path,
    expected_digest: &str,
    remove_on_mismatch: bool,
) -> Result<(), String> {
    let expected_hex = expected_digest
        .trim()
        .strip_prefix("sha256:")
        .unwrap_or(expected_digest.trim());
    if expected_hex.len() != 64 || !expected_hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("Invalid expected SHA-256 digest: '{expected_digest}'"));
    }
    let computed = crate::updater::sha256_file(path)?;
    if !computed.eq_ignore_ascii_case(expected_hex) {
        if remove_on_mismatch {
            let _ = fs::remove_file(path);
        }
        return Err(format!(
            "SHA-256 verification failed (expected {expected_hex}, got {computed}); cached file removed, retry to re-download"
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn extract_tar_gz(archive: &Path, dest_dir: &Path) -> Result<(), String> {
    let archive_str = archive
        .to_str()
        .ok_or_else(|| "Archive path is not valid UTF-8".to_string())?;
    let dest_str = dest_dir
        .to_str()
        .ok_or_else(|| "Extract path is not valid UTF-8".to_string())?;
    let mut cmd = Command::new("tar");
    cmd.args(["-xzf", archive_str, "-C", dest_str]);
    let out = crate::proc_util::run_with_timeout(cmd, Duration::from_secs(120), 65536)
        .map_err(|e| format!("Failed to run tar: {e}"))?;
    if !out.success {
        return Err(cmd_error_detail(&out, "tar extraction failed"));
    }
    Ok(())
}

#[cfg(windows)]
fn extract_zip(archive: &Path, dest_dir: &Path) -> Result<(), String> {
    let archive_str = archive
        .to_str()
        .ok_or_else(|| "Archive path is not valid UTF-8".to_string())?;
    let dest_str = dest_dir
        .to_str()
        .ok_or_else(|| "Extract path is not valid UTF-8".to_string())?;

    let mut tar = Command::new("tar.exe");
    tar.args(["-xf", archive_str, "-C", dest_str]);
    if let Ok(out) = crate::proc_util::run_with_timeout(tar, Duration::from_secs(600), 65536) {
        if out.success {
            return Ok(());
        }
    }

    let mut ps = Command::new("powershell.exe");
    ps.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; Expand-Archive -LiteralPath $env:REO_ZIP -DestinationPath $env:REO_DEST -Force",
    ])
    .env("REO_ZIP", archive_str)
    .env("REO_DEST", dest_str);

    let out = crate::proc_util::run_with_timeout(ps, Duration::from_secs(600), 65536)
        .map_err(|e| format!("Failed to extract zip: {e}"))?;
    if !out.success {
        return Err(cmd_error_detail(&out, "Zip extraction failed"));
    }
    Ok(())
}

#[cfg(unix)]
fn set_executable(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755))
        .map_err(|e| format!("Failed to chmod {}: {e}", path.display()))
}

fn find_file_named(dir: &Path, filename: &str) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && path.file_name().and_then(|n| n.to_str()) == Some(filename) {
            return Some(path);
        }
        if path.is_dir() {
            if let Some(found) = find_file_named(&path, filename) {
                return Some(found);
            }
        }
    }
    None
}

fn install_binary_from_archive(
    ctx: &RunContext,
    url: &str,
    expected_sha256: Option<&str>,
    bin_name: &str,
    display_name: &str,
) -> Result<PathBuf, String> {
    let temp = TempDirGuard::create()?;
    let extract_dir = temp.path().join("out");
    fs::create_dir_all(&extract_dir)
        .map_err(|e| format!("Failed to create extract dir: {e}"))?;

    #[cfg(unix)]
    let (archive_name, target_filename) = ("archive.tar.gz", bin_name.to_string());
    #[cfg(windows)]
    let (archive_name, target_filename) = ("archive.zip", format!("{bin_name}.exe"));

    let archive_path = temp.path().join(archive_name);
    ctx.emit_step(
        format!("Downloading {display_name}…"),
        Some(&format!("▸ downloading {bin_name} archive")),
    );
    download_file(url, &archive_path, Duration::from_secs(180), Some(ctx))?;

    if let Some(digest) = expected_sha256 {
        ctx.emit_step(
            format!("Verifying {display_name} SHA-256…"),
            Some(&format!("▸ verifying {bin_name} archive sha256")),
        );
        verify_file_sha256_digest(&archive_path, digest, true)?;
    }

    ctx.emit_step(
        format!("Extracting {display_name}…"),
        Some(&format!("▸ unpacking {target_filename}")),
    );
    #[cfg(unix)]
    extract_tar_gz(&archive_path, &extract_dir)?;
    #[cfg(windows)]
    extract_zip(&archive_path, &extract_dir)?;

    let extracted = find_file_named(&extract_dir, &target_filename)
        .ok_or_else(|| format!("Binary '{target_filename}' not found in downloaded archive"))?;

    let managed_bin = crate::tools::managed_bin_dir();
    fs::create_dir_all(&managed_bin)
        .map_err(|e| format!("Failed to create managed bin dir: {e}"))?;
    let dest = managed_bin.join(&target_filename);
    if let Ok(meta) = fs::symlink_metadata(&dest) {
        if meta.file_type().is_symlink() {
            return Err(format!("Refusing to overwrite symlink at {}", dest.display()));
        }
    }
    fs::copy(&extracted, &dest)
        .map_err(|e| format!("Failed to install {target_filename}: {e}"))?;

    #[cfg(unix)]
    set_executable(&dest)?;

    Ok(dest)
}

fn install_starship(ctx: &RunContext) -> Result<String, String> {
    let arch = if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        "x86_64"
    };
    #[cfg(unix)]
    let url = format!(
        "https://github.com/starship/starship/releases/latest/download/starship-{arch}-unknown-linux-musl.tar.gz"
    );
    #[cfg(windows)]
    let url = format!(
        "https://github.com/starship/starship/releases/latest/download/starship-{arch}-pc-windows-msvc.zip"
    );

    let dest = install_binary_from_archive(ctx, &url, None, "starship", "Starship Prompt")?;
    Ok(format!("Installed to {}", dest.display()))
}

fn install_zoxide(ctx: &RunContext) -> Result<String, String> {
    ctx.emit_step(
        "Resolving latest Zoxide release…",
        Some("▸ querying latest zoxide release"),
    );
    let release = fetch_json("https://api.github.com/repos/ajeetdsouza/zoxide/releases/latest")?;
    let arch = if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        "x86_64"
    };
    #[cfg(unix)]
    let suffix = format!("-{arch}-unknown-linux-musl.tar.gz");
    #[cfg(windows)]
    let suffix = format!("-{arch}-pc-windows-msvc.zip");

    let (url, sha256) = find_github_asset(&release, &suffix)?;
    let dest =
        install_binary_from_archive(ctx, &url, sha256.as_deref(), "zoxide", "Zoxide (zi)")?;
    Ok(format!("Installed to {}", dest.display()))
}

fn install_fzf(ctx: &RunContext) -> Result<String, String> {
    ctx.emit_step(
        "Resolving latest fzf release…",
        Some("▸ querying latest fzf release"),
    );
    let release = fetch_json("https://api.github.com/repos/junegunn/fzf/releases/latest")?;
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "amd64"
    };
    #[cfg(unix)]
    let suffix = format!("-linux_{arch}.tar.gz");
    #[cfg(windows)]
    let suffix = format!("-windows_{arch}.zip");

    let (url, sha256) = find_github_asset(&release, &suffix)?;
    let dest = install_binary_from_archive(ctx, &url, sha256.as_deref(), "fzf", "fzf")?;
    Ok(format!("Installed to {}", dest.display()))
}

#[derive(Debug, PartialEq, Eq)]
struct PullLineEvent {
    status: String,
    digest: Option<String>,
    completed: Option<u64>,
    total: Option<u64>,
    error: Option<String>,
}

fn parse_ollama_pull_line(line: &str) -> Option<PullLineEvent> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    let val: serde_json::Value = serde_json::from_str(trimmed).ok()?;
    let error = val
        .get("error")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let status = val
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let digest = val
        .get("digest")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let completed = val.get("completed").and_then(|v| v.as_u64());
    let total = val.get("total").and_then(|v| v.as_u64());
    Some(PullLineEvent {
        status,
        digest,
        completed,
        total,
        error,
    })
}

fn pull_ollama_model_streaming(
    ctx: &RunContext,
    addr: SocketAddr,
    model: &str,
) -> Result<(), String> {
    if is_cancelled() {
        return Err(CANCELLED_ERR.to_string());
    }
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(5))
        .map_err(|e| format!("Failed to connect to Ollama service at {addr}: {e}"))?;
    // Short read timeout so Cancel and the 12s zero-byte stall watchdog fire promptly.
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(15)));

    let body = serde_json::json!({
        "model": model,
        "stream": true
    })
    .to_string();
    let req = format!(
        "POST /api/pull HTTP/1.0\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("Failed sending pull request to Ollama: {e}"))?;

    let mut reader = BufReader::new(stream);
    let mut header_line = String::new();
    let mut http_status = 200u16;
    let mut first_line = true;
    let header_started = Instant::now();
    loop {
        if is_cancelled() {
            return Err(CANCELLED_ERR.to_string());
        }
        match reader.read_line(&mut header_line) {
            Ok(0) => break,
            Ok(_) => {
                if header_line == "\r\n" || header_line == "\n" {
                    header_line.clear();
                    break;
                }
                if first_line {
                    first_line = false;
                    if let Some(code) = header_line
                        .split_whitespace()
                        .nth(1)
                        .and_then(|c| c.parse::<u16>().ok())
                    {
                        http_status = code;
                    }
                }
                header_line.clear();
            }
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                if header_started.elapsed() >= PULL_STALL_TIMEOUT {
                    return Err(format!(
                        "Ollama daemon did not respond within {}s",
                        PULL_STALL_TIMEOUT.as_secs()
                    ));
                }
                continue;
            }
            Err(e) => return Err(format!("Failed reading Ollama pull headers: {e}")),
        }
    }

    let deadline = Instant::now() + Duration::from_secs(1500);
    let mut layers: HashMap<String, (u64, u64)> = HashMap::new();
    let mut last_emit = Instant::now() - EMIT_THROTTLE;
    let mut prev_bytes = 0u64;
    let mut prev_sample_at = Instant::now();
    let mut smoothed_bps = 0u64;
    let mut last_phase = String::new();
    let mut saw_success = false;
    let mut max_seen_done = 0u64;
    let mut last_progress_at = Instant::now();
    let mut silent_since = Instant::now();

    let mut line = String::new();
    loop {
        if is_cancelled() {
            return Err(CANCELLED_ERR.to_string());
        }
        if Instant::now() >= deadline {
            return Err(format!("Timed out pulling {model}"));
        }

        let (sum_done_now, sum_total_now) = layers
            .values()
            .fold((0u64, 0u64), |(acc_d, acc_t), &(d, t)| {
                (acc_d.saturating_add(d), acc_t.saturating_add(t))
            });
        let still_downloading = sum_total_now == 0 || sum_done_now < sum_total_now;
        if still_downloading && last_progress_at.elapsed() >= PULL_STALL_TIMEOUT {
            return Err(format!(
                "no download progress for {}s at {sum_done_now} bytes",
                PULL_STALL_TIMEOUT.as_secs()
            ));
        }

        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                silent_since = Instant::now();
            }
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                if silent_since.elapsed() >= Duration::from_secs(30) {
                    return Err(format!("Ollama pull stream silent for 30s while pulling {model}"));
                }
                continue;
            }
            Err(e) => return Err(format!("Interrupted while pulling {model}: {e}")),
        }

        let parsed = parse_ollama_pull_line(&line);
        line.clear();
        let Some(ev) = parsed else {
            continue;
        };
        if let Some(err) = ev.error {
            return Err(err);
        }
        if !(200..300).contains(&http_status) {
            return Err(format!("Ollama /api/pull returned HTTP {http_status}"));
        }

        if let (Some(digest), Some(total)) = (ev.digest.as_ref(), ev.total) {
            if total > 0 {
                let done = ev.completed.unwrap_or(0).min(total);
                layers.insert(digest.clone(), (done, total));
            }
        }

        let (sum_done, sum_total) = layers
            .values()
            .fold((0u64, 0u64), |(acc_d, acc_t), &(d, t)| {
                (acc_d.saturating_add(d), acc_t.saturating_add(t))
            });

        if sum_done > max_seen_done {
            max_seen_done = sum_done;
            last_progress_at = Instant::now();
        }

        let phase_key = if ev.status.starts_with("pulling ") && ev.digest.is_some() {
            "pulling_layers"
        } else {
            ev.status.as_str()
        };

        if matches!(phase_key, "verifying sha256 digest" | "writing manifest") {
            last_progress_at = Instant::now();
        }

        if !phase_key.is_empty() && phase_key != last_phase {
            last_phase = phase_key.to_string();
            let human_log = match phase_key {
                "pulling manifest" => format!("▸ pulling {model} manifest"),
                "pulling_layers" => format!("▸ streaming {model} model layers"),
                "verifying sha256 digest" => format!("▸ verifying {model} sha256 digest"),
                "writing manifest" => format!("▸ writing {model} local manifest"),
                "success" => format!("✓ {model} model verified"),
                other => format!("▸ {other}"),
            };
            ctx.emit_log(human_log);
        }

        if ev.status == "success" {
            saw_success = true;
            let final_total = sum_total.max(sum_done);
            ctx.emit_transfer(
                Some(&format!("Model {model} ready")),
                final_total,
                final_total,
                smoothed_bps,
            );
            break;
        }

        let now = Instant::now();
        if now.duration_since(last_emit) >= EMIT_THROTTLE {
            let dt = now.duration_since(prev_sample_at).as_secs_f64();
            if dt >= 0.08 && sum_done >= prev_bytes {
                let inst = ((sum_done - prev_bytes) as f64 / dt) as u64;
                smoothed_bps = if smoothed_bps == 0 {
                    inst
                } else {
                    (smoothed_bps * 7 + inst * 3) / 10
                };
                prev_bytes = sum_done;
                prev_sample_at = now;
            }
            let step_label = if phase_key == "pulling_layers" {
                format!("Pulling {model} fast reasoning weights…")
            } else if !ev.status.is_empty() {
                format!("Ollama: {}…", ev.status)
            } else {
                format!("Pulling {model}…")
            };
            ctx.emit_transfer(Some(&step_label), sum_done, sum_total, smoothed_bps);
            last_emit = now;
        }
    }

    if saw_success || crate::tools::is_ollama_model_pulled(model) {
        Ok(())
    } else {
        Err(format!("Pull stream closed before {model} completed"))
    }
}

#[derive(Debug, PartialEq, Eq)]
struct OciModelManifest {
    model_digest: String,
    model_size: u64,
    template_digest: Option<String>,
    params_digest: Option<String>,
    license_digest: Option<String>,
}

fn is_valid_ref_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg != "."
        && seg != ".."
        && seg
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn is_valid_sha256_digest(digest: &str) -> bool {
    let Some(hex) = digest.strip_prefix("sha256:") else {
        return false;
    };
    hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit())
}

fn parse_ollama_model_ref(model: &str) -> Result<(String, String, String), String> {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return Err("Ollama model name cannot be empty".to_string());
    }
    let (repo, tag) = match trimmed.split_once(':') {
        Some((r, t)) if !t.is_empty() => (r, t),
        Some((r, _)) => (r, "latest"),
        None => (trimmed, "latest"),
    };
    let (ns, name) = match repo.split_once('/') {
        Some((ns, name)) => (ns, name),
        None => ("library", repo),
    };
    if !is_valid_ref_segment(ns) || !is_valid_ref_segment(name) || !is_valid_ref_segment(tag) {
        return Err(format!("Invalid Ollama model reference: '{model}'"));
    }
    Ok((ns.to_string(), name.to_string(), tag.to_string()))
}

fn parse_oci_model_manifest(val: &serde_json::Value) -> Result<OciModelManifest, String> {
    let layers = val
        .get("layers")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Ollama OCI manifest is missing layers".to_string())?;

    let mut model_digest: Option<String> = None;
    let mut model_size: u64 = 0;
    let mut template_digest: Option<String> = None;
    let mut params_digest: Option<String> = None;
    let mut license_digest: Option<String> = None;

    for layer in layers {
        let Some(media_type) = layer.get("mediaType").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(digest) = layer.get("digest").and_then(|v| v.as_str()) else {
            continue;
        };
        if !is_valid_sha256_digest(digest) {
            continue;
        }
        match media_type {
            "application/vnd.ollama.image.model" => {
                let size = layer.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                if size > 0 {
                    model_digest = Some(digest.to_string());
                    model_size = size;
                }
            }
            "application/vnd.ollama.image.template" => {
                template_digest = Some(digest.to_string());
            }
            "application/vnd.ollama.image.params" => {
                params_digest = Some(digest.to_string());
            }
            "application/vnd.ollama.image.license" => {
                license_digest = Some(digest.to_string());
            }
            _ => {}
        }
    }

    let model_digest =
        model_digest.ok_or_else(|| "OCI manifest has no valid GGUF model layer".to_string())?;
    Ok(OciModelManifest {
        model_digest,
        model_size,
        template_digest,
        params_digest,
        license_digest,
    })
}

fn format_modelfile_param_value(val: &serde_json::Value) -> Option<String> {
    match val {
        serde_json::Value::String(s) => serde_json::to_string(s).ok(),
        serde_json::Value::Number(n) => Some(n.to_string()),
        serde_json::Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn build_oci_modelfile(
    gguf_filename: &str,
    template: Option<&str>,
    params_json: Option<&str>,
    license: Option<&str>,
) -> Result<String, String> {
    if gguf_filename.is_empty()
        || gguf_filename.contains('\n')
        || gguf_filename.contains('\r')
        || gguf_filename.contains('/')
        || gguf_filename.contains('\\')
    {
        return Err("Invalid relative GGUF filename for Modelfile".to_string());
    }

    let mut out = format!("FROM {gguf_filename}\n");

    if let Some(tpl) = template {
        if !tpl.is_empty() {
            if tpl.contains("\"\"\"") {
                return Err("Model template contains unsupported triple-quote delimiter".to_string());
            }
            out.push_str("TEMPLATE \"\"\"");
            out.push_str(tpl);
            out.push_str("\"\"\"\n");
        }
    }

    if let Some(raw_params) = params_json {
        if !raw_params.trim().is_empty() {
            let map: BTreeMap<String, serde_json::Value> = serde_json::from_str(raw_params)
                .map_err(|e| format!("Failed to parse Ollama model params JSON: {e}"))?;
            for (key, value) in map {
                if key.is_empty()
                    || !key
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
                {
                    continue;
                }
                match value {
                    serde_json::Value::Array(items) => {
                        for item in items {
                            if let Some(formatted) = format_modelfile_param_value(&item) {
                                out.push_str(&format!("PARAMETER {key} {formatted}\n"));
                            }
                        }
                    }
                    other => {
                        if let Some(formatted) = format_modelfile_param_value(&other) {
                            out.push_str(&format!("PARAMETER {key} {formatted}\n"));
                        }
                    }
                }
            }
        }
    }

    if let Some(lic) = license {
        if !lic.trim().is_empty() && !lic.contains("\"\"\"") {
            out.push_str("LICENSE \"\"\"");
            out.push_str(lic);
            out.push_str("\"\"\"\n");
        }
    }

    Ok(out)
}

fn fetch_small_oci_blob_text(
    ns: &str,
    name: &str,
    digest: &str,
    temp_path: &Path,
) -> Result<String, String> {
    let url = format!("https://registry.ollama.ai/v2/{ns}/{name}/blobs/{digest}");
    download_file_resumable(&url, temp_path, 0, false, Duration::from_secs(30), None)?;
    verify_file_sha256_digest(temp_path, digest, true)?;
    fs::read_to_string(temp_path)
        .map_err(|e| format!("Failed reading OCI blob {digest}: {e}"))
}

/// Direct IPv4-first OCI download fallback for hosts where Ollama's internal
/// dual-stack downloader stalls on blackholed IPv6 or CDN edge retries.
fn pull_ollama_model_direct_oci(
    ctx: &RunContext,
    ollama_bin: &Path,
    model: &str,
) -> Result<(), String> {
    if is_cancelled() {
        return Err(CANCELLED_ERR.to_string());
    }
    let (ns, name, tag) = parse_ollama_model_ref(model)?;

    ctx.emit_step(
        format!("Fetching {model} manifest over IPv4…"),
        Some(&format!("▸ switching to direct IPv4 download for {model} (resumable)")),
    );
    let manifest_url = format!("https://registry.ollama.ai/v2/{ns}/{name}/manifests/{tag}");
    let manifest_json = fetch_json(&manifest_url)?;
    let manifest = parse_oci_model_manifest(&manifest_json)?;

    let short_hex = &manifest.model_digest["sha256:".len()..("sha256:".len() + 12)];
    let cache_dir = dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("reonucleus")
        .join("ollama-cache");
    create_private_dir_all(&cache_dir)?;

    let gguf_name = format!("reonucleus-blob-{short_hex}.gguf");
    let gguf_path = cache_dir.join(&gguf_name);
    let existing_len = fs::metadata(&gguf_path).map(|m| m.len()).unwrap_or(0);
    if existing_len > 0 && existing_len < manifest.model_size {
        let mb = existing_len as f64 / (1024.0 * 1024.0);
        ctx.emit_log(format!("▸ resuming cached {model} weights ({mb:.1} MB already saved)"));
    }

    ctx.emit_step(
        format!("Downloading {model} weights over IPv4…"),
        Some(&format!("▸ streaming {model} GGUF blob via IPv4")),
    );
    let blob_url = format!(
        "https://registry.ollama.ai/v2/{ns}/{name}/blobs/{}",
        manifest.model_digest
    );
    download_file_resumable(
        &blob_url,
        &gguf_path,
        manifest.model_size,
        true,
        Duration::from_secs(1800),
        Some(ctx),
    )?;

    if is_cancelled() {
        return Err(CANCELLED_ERR.to_string());
    }

    let actual_len = fs::metadata(&gguf_path).map(|m| m.len()).unwrap_or(0);
    if actual_len != manifest.model_size {
        if actual_len > manifest.model_size {
            let _ = fs::remove_file(&gguf_path);
        }
        return Err(format!(
            "Downloaded model size mismatch ({actual_len} / {} bytes); retry to resume",
            manifest.model_size
        ));
    }

    ctx.emit_step(
        format!("Verifying {model} SHA-256 digest…"),
        Some(&format!("▸ verifying {model} sha256 digest")),
    );
    verify_file_sha256_digest(&gguf_path, &manifest.model_digest, true)?;

    let meta_temp = TempDirGuard::create()?;
    let template = match manifest.template_digest.as_deref() {
        Some(d) => Some(fetch_small_oci_blob_text(
            &ns,
            &name,
            d,
            &meta_temp.path().join("template.txt"),
        )?),
        None => None,
    };
    let params = match manifest.params_digest.as_deref() {
        Some(d) => Some(fetch_small_oci_blob_text(
            &ns,
            &name,
            d,
            &meta_temp.path().join("params.json"),
        )?),
        None => None,
    };
    let license = match manifest.license_digest.as_deref() {
        Some(d) => fetch_small_oci_blob_text(
            &ns,
            &name,
            d,
            &meta_temp.path().join("license.txt"),
        )
        .ok(),
        None => None,
    };

    if is_cancelled() {
        return Err(CANCELLED_ERR.to_string());
    }

    let modelfile_text = build_oci_modelfile(
        &gguf_name,
        template.as_deref(),
        params.as_deref(),
        license.as_deref(),
    )?;
    let modelfile_name = format!("Modelfile-{short_hex}");
    let modelfile_path = cache_dir.join(&modelfile_name);
    fs::write(&modelfile_path, modelfile_text)
        .map_err(|e| format!("Failed writing temporary Modelfile: {e}"))?;

    ctx.emit_step(
        format!("Importing {model} into local Ollama…"),
        Some(&format!("▸ importing {model} weights into local ollama daemon")),
    );

    let mut create_cmd = Command::new(ollama_bin);
    create_cmd
        .current_dir(&cache_dir)
        .args(["create", model, "-f", &modelfile_name])
        .env("PATH", crate::tools::augmented_path_env());
    let out = crate::proc_util::run_with_timeout(create_cmd, Duration::from_secs(300), 65536);
    let _ = fs::remove_file(&modelfile_path);

    let out = out.map_err(|e| format!("Failed running ollama create for {model}: {e}"))?;
    if !out.success {
        return Err(cmd_error_detail(
            &out,
            "Failed to import downloaded model into local Ollama",
        ));
    }

    let _ = fs::remove_file(&gguf_path);
    ctx.emit_transfer(
        Some(&format!("Model {model} ready")),
        manifest.model_size,
        manifest.model_size,
        0,
    );
    ctx.emit_log(format!("✓ {model} imported and verified"));
    Ok(())
}

fn install_ollama(ctx: &RunContext) -> Result<String, String> {
    if crate::tools::resolve_tool_binary("ollama").is_none() {
        let temp = TempDirGuard::create()?;
        let arch = if cfg!(target_arch = "aarch64") {
            "arm64"
        } else {
            "amd64"
        };

        ctx.emit_step(
            "Downloading headless Ollama CLI…",
            Some("▸ downloading standalone ollama CLI (no desktop GUI)"),
        );

        #[cfg(unix)]
        {
            if crate::tools::resolve_tool_binary("zstd").is_none()
                && crate::tools::resolve_tool_binary("unzstd").is_none()
            {
                return Err(
                    "Missing 'zstd' decompression utility on Linux. Install package 'zstd' and retry."
                        .to_string(),
                );
            }
            let url = format!("https://ollama.com/download/ollama-linux-{arch}.tar.zst");
            let archive = temp.path().join("ollama.tar.zst");
            download_file(&url, &archive, Duration::from_secs(1200), Some(ctx))?;

            ctx.emit_step(
                "Extracting Ollama CLI to ~/.local…",
                Some("▸ extracting ollama runtime into ~/.local"),
            );
            let prefix = crate::tools::managed_prefix_dir();
            let bin_dir = crate::tools::managed_bin_dir();
            let lib_dir = prefix.join("lib").join("ollama");
            fs::create_dir_all(&bin_dir)
                .map_err(|e| format!("Failed to create ~/.local/bin: {e}"))?;
            fs::create_dir_all(&lib_dir)
                .map_err(|e| format!("Failed to create ~/.local/lib/ollama: {e}"))?;

            let archive_str = archive
                .to_str()
                .ok_or_else(|| "Archive path is not valid UTF-8".to_string())?;
            let prefix_str = prefix
                .to_str()
                .ok_or_else(|| "Prefix path is not valid UTF-8".to_string())?;

            let mut tar_zstd = Command::new("tar");
            tar_zstd.args(["--zstd", "-xf", archive_str, "-C", prefix_str]);
            let primary_ok = matches!(
                crate::proc_util::run_with_timeout(tar_zstd, Duration::from_secs(300), 65536),
                Ok(ref out) if out.success
            );

            if !primary_ok {
                let mut fallback = Command::new("sh");
                fallback.args([
                    "-c",
                    r#"if command -v zstd >/dev/null 2>&1; then zstd -d -c "$1"; else unzstd -c "$1"; fi | tar -xf - -C "$2""#,
                    "--",
                    archive_str,
                    prefix_str,
                ]);
                let out = crate::proc_util::run_with_timeout(
                    fallback,
                    Duration::from_secs(300),
                    65536,
                )
                .map_err(|e| format!("Failed to extract Ollama archive: {e}"))?;
                if !out.success {
                    let _ = fs::remove_file(&archive);
                    return Err(cmd_error_detail(&out, "Ollama extraction failed"));
                }
            }

            let _ = fs::remove_file(&archive);
            let ollama_bin_path = bin_dir.join("ollama");
            if ollama_bin_path.is_file() {
                set_executable(&ollama_bin_path)?;
            }
        }

        #[cfg(windows)]
        {
            let url = format!("https://ollama.com/download/ollama-windows-{arch}.zip");
            let archive = temp.path().join("ollama.zip");
            download_file(&url, &archive, Duration::from_secs(1200), Some(ctx))?;

            ctx.emit_step(
                "Extracting headless Ollama CLI…",
                Some("▸ extracting standalone ollama.exe (no tray app)"),
            );
            let ollama_dir = crate::tools::managed_ollama_dir();
            fs::create_dir_all(&ollama_dir)
                .map_err(|e| format!("Failed to create Ollama dir: {e}"))?;
            let res = extract_zip(&archive, &ollama_dir);
            let _ = fs::remove_file(&archive);
            res?;
        }
    } else {
        ctx.emit_log("▸ existing ollama CLI binary detected");
    }

    let ollama_bin = crate::tools::resolve_tool_binary("ollama")
        .ok_or_else(|| "Ollama CLI binary not found after extraction".to_string())?;

    ctx.emit_step(
        "Starting background Ollama service…",
        Some("▸ ensuring background ollama daemon is listening"),
    );
    let addr = crate::ai::ensure_ollama_server_running(&ollama_bin)?;

    let model = crate::config::DEFAULT_OLLAMA_MODEL;
    if !crate::tools::is_ollama_model_pulled(model) {
        ctx.emit_step(
            format!("Pulling {model} fast reasoning model…"),
            Some(&format!("▸ connecting to ollama daemon at {addr}")),
        );
        if let Err(stream_err) = pull_ollama_model_streaming(ctx, addr, model) {
            if is_cancelled() {
                return Err(CANCELLED_ERR.to_string());
            }
            ctx.emit_log(format!("▸ ollama daemon pull stalled ({stream_err})"));
            pull_ollama_model_direct_oci(ctx, &ollama_bin, model)?;
        }
    } else {
        ctx.emit_log(format!("▸ {model} already cached locally"));
    }

    Ok(format!("Ollama CLI + {model} ready"))
}

fn install_claude(ctx: &RunContext) -> Result<String, String> {
    let Some(npm_bin) = crate::tools::resolve_tool_binary("npm") else {
        return Err("Node.js / npm is required to install Claude Code CLI".to_string());
    };
    ctx.emit_step(
        "Installing Claude Code CLI via npm…",
        Some("▸ installing @anthropic-ai/claude-code via npm"),
    );

    let mut cmd = Command::new(npm_bin);
    cmd.env("PATH", crate::tools::augmented_path_env());

    #[cfg(unix)]
    {
        let prefix = crate::tools::managed_prefix_dir();
        let prefix_str = prefix
            .to_str()
            .ok_or_else(|| "Managed prefix path is not valid UTF-8".to_string())?;
        cmd.args(["install", "-g", "--prefix", prefix_str, "@anthropic-ai/claude-code"]);
    }
    #[cfg(windows)]
    {
        cmd.args(["install", "-g", "@anthropic-ai/claude-code"]);
    }

    let out = crate::proc_util::run_with_timeout(cmd, Duration::from_secs(300), 65536)
        .map_err(|e| format!("Failed to run npm: {e}"))?;
    if !out.success {
        return Err(cmd_error_detail(&out, "npm install failed"));
    }
    Ok("Installed Claude Code CLI".to_string())
}

#[cfg(windows)]
fn add_dirs_to_windows_user_path(dirs: &[PathBuf]) {
    let joined = dirs
        .iter()
        .filter_map(|p| p.to_str())
        .collect::<Vec<_>>()
        .join(";");
    if joined.is_empty() {
        return;
    }

    let mut ps = Command::new("powershell.exe");
    ps.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "$ErrorActionPreference = 'Stop'; $cur = [Environment]::GetEnvironmentVariable('Path', 'User'); $parts = @(); if ($cur) { $parts = @($cur -split ';' | ForEach-Object { $_.Trim().TrimEnd('\\') } | Where-Object { $_ -ne '' }) }; $add = $env:REO_ADD_DIRS -split ';'; foreach ($raw in $add) { $d = $raw.Trim().TrimEnd('\\'); if ($d -and ($parts -notcontains $d)) { $parts += $d } }; $updated = $parts -join ';'; [Environment]::SetEnvironmentVariable('Path', $updated, 'User')",
    ])
    .env("REO_ADD_DIRS", joined);

    let _ = crate::proc_util::run_with_timeout(ps, Duration::from_secs(15), 4096);
}

fn install_single_tool(ctx: &RunContext, id: &str) -> Result<String, String> {
    match id {
        "starship" => install_starship(ctx),
        "zoxide" => install_zoxide(ctx),
        "fzf" => install_fzf(ctx),
        "ollama" => install_ollama(ctx),
        "claude" => install_claude(ctx),
        other => Err(format!("Unsupported tool id: {other}")),
    }
}

#[tauri::command]
pub fn get_tool_install_state() -> ToolInstallProgressPayload {
    current_snapshot()
}

#[tauri::command]
pub fn cancel_tool_install(app: tauri::AppHandle) -> ToolInstallProgressPayload {
    CANCEL_REQUESTED.store(true, Ordering::Relaxed);
    let snapshot = {
        let mut guard = match INSTALL_STATE.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let state = guard.get_or_insert_with(ToolInstallProgressPayload::default);
        if state.active {
            state.step = "Cancelling setup…".to_string();
            state.speed_bps = 0;
            push_bounded_log(
                &mut state.logs,
                format!(
                    "{}  ! cancellation requested by user",
                    format_ms_stamp(state.elapsed_ms)
                ),
            );
        }
        state.clone()
    };
    let _ = app.emit("tool-install-progress", &snapshot);
    snapshot
}

#[tauri::command]
pub fn install_tools(
    app: tauri::AppHandle,
    tool_ids: Vec<String>,
) -> Result<ToolInstallProgressPayload, String> {
    let mut unique_ids = Vec::new();
    for raw in tool_ids {
        let trimmed = raw.trim().to_string();
        if !trimmed.is_empty() && !unique_ids.contains(&trimmed) {
            unique_ids.push(trimmed);
        }
    }

    {
        let mut guard = match INSTALL_STATE.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(existing) = guard.as_ref() {
            if existing.active {
                return Ok(existing.clone());
            }
        }
        CANCEL_REQUESTED.store(false, Ordering::Relaxed);
        let initial_logs = if unique_ids.is_empty() {
            Vec::new()
        } else {
            vec![format!(
                "00:00.0  ▸ queued {} package{} ({})",
                unique_ids.len(),
                if unique_ids.len() == 1 { "" } else { "s" },
                unique_ids.join(", ")
            )]
        };
        let initial = ToolInstallProgressPayload {
            active: !unique_ids.is_empty(),
            current_id: unique_ids.first().cloned(),
            current_name: unique_ids.first().map(|id| tool_display_name(id).to_string()),
            step: if unique_ids.is_empty() {
                "No tools selected".to_string()
            } else {
                "Preparing background setup…".to_string()
            },
            completed: 0,
            total: unique_ids.len(),
            queue: unique_ids.clone(),
            percent: None,
            bytes_done: 0,
            bytes_total: 0,
            speed_bps: 0,
            elapsed_ms: 0,
            logs: initial_logs,
            results: Vec::new(),
        };
        *guard = Some(initial.clone());
        let _ = app.emit("tool-install-progress", &initial);
        if unique_ids.is_empty() {
            return Ok(initial);
        }
    }

    let initial_snapshot = current_snapshot();
    thread::spawn(move || {
        let ctx = RunContext {
            app,
            started: Instant::now(),
        };

        for (idx, id) in unique_ids.iter().enumerate() {
            if is_cancelled() {
                break;
            }
            let name = tool_display_name(id).to_string();
            let item_started = Instant::now();
            ctx.update_and_emit(|s| {
                s.current_id = Some(id.clone());
                s.current_name = Some(name.clone());
                s.step = format!("Setting up {name}…");
                s.percent = None;
                s.bytes_done = 0;
                s.bytes_total = 0;
                s.speed_bps = 0;
            });

            let result = match install_single_tool(&ctx, id) {
                Ok(msg) => {
                    let secs = item_started.elapsed().as_secs_f32();
                    let log_line = format!("{}  ✓ {id} · {msg} ({secs:.1}s)", ctx.format_stamp());
                    ctx.update_and_emit(|s| push_bounded_log(&mut s.logs, log_line));
                    ToolInstallItemResult {
                        id: id.clone(),
                        name,
                        success: true,
                        message: msg,
                    }
                }
                Err(err) => {
                    let log_line = format!("{}  ✗ {id} · {err}", ctx.format_stamp());
                    ctx.update_and_emit(|s| push_bounded_log(&mut s.logs, log_line));
                    ToolInstallItemResult {
                        id: id.clone(),
                        name,
                        success: false,
                        message: err,
                    }
                }
            };

            ctx.update_and_emit(|s| {
                s.completed = idx + 1;
                s.results.push(result);
            });

            if is_cancelled() {
                break;
            }
        }

        #[cfg(windows)]
        if current_snapshot().results.iter().any(|r| r.success) {
            ctx.emit_step(
                "Updating Windows User PATH…",
                Some("▸ registering managed bin dirs in Windows User PATH"),
            );
            add_dirs_to_windows_user_path(&[
                crate::tools::managed_bin_dir(),
                crate::tools::managed_ollama_dir(),
            ]);
        }

        crate::tools::invalidate_tool_caches();
        let cancelled = is_cancelled();
        let total_secs = ctx.started.elapsed().as_secs_f32();
        let done_stamp = ctx.format_stamp();
        ctx.update_and_emit(|s| {
            s.active = false;
            s.current_id = None;
            s.current_name = None;
            s.speed_bps = 0;
            if cancelled {
                s.percent = None;
                s.step = "Setup cancelled".to_string();
                push_bounded_log(
                    &mut s.logs,
                    format!("{done_stamp}  ! setup cancelled ({total_secs:.1}s)"),
                );
            } else {
                let failed = s.results.iter().filter(|r| !r.success).count();
                if failed == 0 {
                    s.percent = Some(100.0);
                    s.step = format!("All {} tools ready ({total_secs:.1}s)", s.results.len());
                    push_bounded_log(
                        &mut s.logs,
                        format!("{done_stamp}  ✓ setup finished in {total_secs:.1}s — ready"),
                    );
                } else {
                    s.percent = None;
                    s.step = format!(
                        "Setup finished ({failed} issue{})",
                        if failed == 1 { "" } else { "s" }
                    );
                    push_bounded_log(
                        &mut s.logs,
                        format!("{done_stamp}  ! setup finished with {failed} error(s)"),
                    );
                }
            }
        });
        CANCEL_REQUESTED.store(false, Ordering::Relaxed);
    });

    Ok(initial_snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_last_redirected_content_length() {
        let headers = "HTTP/1.1 302 Found\r\nContent-Length: 0\r\n\r\nHTTP/2 200\r\ncontent-length: 1819484160\r\n\r\n";
        assert_eq!(parse_last_content_length(headers), 1819484160);
        assert_eq!(parse_last_content_length("HTTP/1.1 200 OK\r\n"), 0);
    }

    #[test]
    fn parses_ollama_pull_ndjson_lines() {
        let layer = r#"{"status":"pulling d35e","digest":"sha256:d35e","total":1400000000,"completed":350000000}"#;
        let ev = parse_ollama_pull_line(layer).unwrap();
        assert_eq!(ev.status, "pulling d35e");
        assert_eq!(ev.digest.as_deref(), Some("sha256:d35e"));
        assert_eq!(ev.completed, Some(350_000_000));
        assert_eq!(ev.total, Some(1_400_000_000));
        assert_eq!(ev.error, None);

        let err_line = r#"{"error":"pull model manifest: file does not exist"}"#;
        let err_ev = parse_ollama_pull_line(err_line).unwrap();
        assert_eq!(
            err_ev.error.as_deref(),
            Some("pull model manifest: file does not exist")
        );
    }

    #[test]
    fn bounded_log_ring_caps_entries() {
        let mut logs = Vec::new();
        for i in 0..40 {
            push_bounded_log(&mut logs, format!("line {i}"));
        }
        assert_eq!(logs.len(), MAX_TUI_LOGS);
        assert_eq!(logs.first().map(String::as_str), Some("line 12"));
        assert_eq!(logs.last().map(String::as_str), Some("line 39"));
    }

    #[test]
    fn parses_ollama_model_references() {
        assert_eq!(
            parse_ollama_model_ref("qwen3:1.7b").unwrap(),
            ("library".into(), "qwen3".into(), "1.7b".into())
        );
        assert_eq!(
            parse_ollama_model_ref("llama3.2").unwrap(),
            ("library".into(), "llama3.2".into(), "latest".into())
        );
        assert_eq!(
            parse_ollama_model_ref("alice/coder-mini:q4_K_M").unwrap(),
            ("alice".into(), "coder-mini".into(), "q4_K_M".into())
        );
        assert!(parse_ollama_model_ref("").is_err());
        assert!(parse_ollama_model_ref("../etc/passwd:1").is_err());
        assert!(parse_ollama_model_ref("qwen3:bad/tag").is_err());
    }

    #[test]
    fn parses_oci_model_manifest_layers() {
        let manifest = serde_json::json!({
            "layers": [
                {
                    "mediaType": "application/vnd.ollama.image.model",
                    "digest": "sha256:3d0b790534fe4b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6",
                    "size": 1359279776u64
                },
                {
                    "mediaType": "application/vnd.ollama.image.template",
                    "digest": "sha256:ae370d884f100991174880222668186258384611898723648216719847123456",
                    "size": 1723u64
                },
                {
                    "mediaType": "application/vnd.ollama.image.params",
                    "digest": "sha256:cff3f395ef374b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6",
                    "size": 120u64
                },
                {
                    "mediaType": "application/vnd.ollama.image.license",
                    "digest": "sha256:6e4484b178224b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6",
                    "size": 11338u64
                }
            ]
        });
        let parsed = parse_oci_model_manifest(&manifest).unwrap();
        assert_eq!(parsed.model_size, 1359279776);
        assert_eq!(
            parsed.model_digest,
            "sha256:3d0b790534fe4b79525fc3692950408dca41171676ed7e21db57af5c65ef6ab6"
        );
        assert!(parsed.template_digest.is_some());
        assert!(parsed.params_digest.is_some());
        assert!(parsed.license_digest.is_some());

        let missing_model = serde_json::json!({ "layers": [] });
        assert!(parse_oci_model_manifest(&missing_model).is_err());
    }

    #[test]
    fn builds_relative_oci_modelfile() {
        let params = r#"{"temperature":0.6,"top_k":20,"stop":["<|im_start|>","<|im_end|>"]}"#;
        let mf = build_oci_modelfile(
            "reonucleus-blob-3d0b790534fe.gguf",
            Some("{{ .Prompt }}"),
            Some(params),
            Some("Apache-2.0"),
        )
        .unwrap();
        assert!(mf.starts_with("FROM reonucleus-blob-3d0b790534fe.gguf\n"));
        assert!(mf.contains("TEMPLATE \"\"\"{{ .Prompt }}\"\"\"\n"));
        assert!(mf.contains("PARAMETER stop \"<|im_start|>\"\n"));
        assert!(mf.contains("PARAMETER stop \"<|im_end|>\"\n"));
        assert!(mf.contains("PARAMETER temperature 0.6\n"));
        assert!(mf.contains("PARAMETER top_k 20\n"));
        assert!(mf.contains("LICENSE \"\"\"Apache-2.0\"\"\"\n"));

        assert!(build_oci_modelfile("../escape.gguf", None, None, None).is_err());
        assert!(build_oci_modelfile("blob.gguf", Some("bad \"\"\" tpl"), None, None).is_err());
    }

    #[test]
    fn verifies_and_evicts_corrupted_oci_blob_on_sha256_mismatch() {
        let temp = TempDirGuard::create().unwrap();
        let blob = temp.path().join("blob.gguf");
        fs::write(&blob, b"abc").unwrap();

        let valid_abc = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(verify_file_sha256_digest(&blob, valid_abc, true).is_ok());
        assert!(blob.exists());

        let wrong_digest =
            "sha256:0000000000000000000000000000000000000000000000000000000000000000";
        assert!(verify_file_sha256_digest(&blob, wrong_digest, true).is_err());
        assert!(!blob.exists(), "corrupted cached blob must be evicted");
    }

    #[test]
    fn find_github_asset_enforces_github_origin_and_extracts_digest() {
        let good = serde_json::json!({
            "assets": [{
                "browser_download_url": "https://github.com/junegunn/fzf/releases/download/v1/fzf-linux_amd64.tar.gz",
                "digest": "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
            }]
        });
        let (url, sha) = find_github_asset(&good, "-linux_amd64.tar.gz").unwrap();
        assert!(url.starts_with("https://github.com/"));
        assert!(sha.is_some());

        let evil = serde_json::json!({
            "assets": [{
                "browser_download_url": "https://evil.example/fzf-linux_amd64.tar.gz"
            }]
        });
        assert!(find_github_asset(&evil, "-linux_amd64.tar.gz").is_err());
    }
}
