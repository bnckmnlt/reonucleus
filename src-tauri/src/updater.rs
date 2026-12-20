use serde::Serialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

const GITHUB_LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/bnckmnlt/reonucleus/releases/latest";
const ALLOWED_DOWNLOAD_PREFIX: &str =
    "https://github.com/bnckmnlt/reonucleus/releases/download/";
const ALLOWED_RELEASE_PAGE_PREFIX: &str = "https://github.com/bnckmnlt/reonucleus/";
const MIN_BINARY_BYTES: u64 = 512 * 1024;
const RELEASE_CACHE_TTL: Duration = Duration::from_secs(600);

#[derive(Serialize, Clone, Debug)]
pub struct AppUpdateState {
    pub phase: String,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub applied_version: Option<String>,
    pub release_url: Option<String>,
    pub release_notes: Option<String>,
    pub asset_name: Option<String>,
    pub asset_size: u64,
    pub bytes_done: u64,
    pub speed_bps: u64,
    pub percent: Option<f32>,
    pub can_self_update: bool,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ReleaseAssetInfo {
    version: String,
    release_url: Option<String>,
    release_notes: Option<String>,
    asset_name: Option<String>,
    download_url: Option<String>,
    asset_size: u64,
    sha256: Option<String>,
}

static STARTUP_EXE: OnceLock<Option<PathBuf>> = OnceLock::new();
static UPDATE_STATE: Mutex<Option<AppUpdateState>> = Mutex::new(None);
static CACHED_RELEASE: Mutex<Option<(ReleaseAssetInfo, Instant)>> = Mutex::new(None);
static UPDATE_RUNNING: AtomicBool = AtomicBool::new(false);

struct RunningGuard;

impl Drop for RunningGuard {
    fn drop(&mut self) {
        UPDATE_RUNNING.store(false, Ordering::SeqCst);
    }
}

fn strip_deleted_exe_suffix(path: PathBuf) -> PathBuf {
    if let Some(s) = path.to_str() {
        if let Some(stripped) = s.strip_suffix(" (deleted)") {
            return PathBuf::from(stripped);
        }
    }
    path
}

/// Captures the clean executable path before any atomic self-update rename can
/// cause Linux `/proc/self/exe` to report a ` (deleted)` suffix, and removes
/// leftover Windows `.old` binaries from a prior update.
pub fn init_startup_exe() {
    let resolved = std::env::current_exe().ok().map(strip_deleted_exe_suffix);
    let _ = STARTUP_EXE.set(resolved.clone());

    #[cfg(windows)]
    if let Some(exe) = resolved {
        if let Some(old_path) = windows_old_exe_path(&exe) {
            if let Ok(meta) = fs::symlink_metadata(&old_path) {
                if !meta.file_type().is_symlink() {
                    let _ = fs::remove_file(old_path);
                }
            }
        }
    }
}

#[cfg(windows)]
fn windows_old_exe_path(exe: &Path) -> Option<PathBuf> {
    let parent = exe.parent()?;
    let file_name = exe.file_name()?.to_str()?;
    Some(parent.join(format!("{file_name}.old")))
}

fn startup_exe_path() -> Result<PathBuf, String> {
    STARTUP_EXE
        .get()
        .and_then(|opt| opt.clone())
        .or_else(|| std::env::current_exe().ok())
        .map(strip_deleted_exe_suffix)
        .ok_or_else(|| "Unable to resolve current Reonucleus executable path".to_string())
}

fn expected_asset_name() -> Option<&'static str> {
    if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Some("reonucleus-linux-x64")
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        Some("reonucleus-windows-x64.exe")
    } else {
        None
    }
}

fn is_cargo_target_path(path: &Path) -> bool {
    let normalized = path.to_string_lossy().replace('\\', "/");
    normalized.contains("/target/debug/")
        || normalized.contains("/target/release/")
        || normalized.contains("/target/release-local/")
}

fn resolve_self_update_target() -> Result<PathBuf, String> {
    if expected_asset_name().is_none() {
        return Err(
            "Prebuilt self-update binaries are currently available for Linux x64 and Windows x64."
                .to_string(),
        );
    }
    let exe = startup_exe_path()?;
    if is_cargo_target_path(&exe) {
        return Err(
            "Running from a local Cargo build directory — update with git pull / cargo build instead."
                .to_string(),
        );
    }
    let Some(parent) = exe.parent() else {
        return Err("Executable has no parent directory".to_string());
    };
    if !parent.is_dir() {
        return Err("Executable install directory is not accessible".to_string());
    }
    Ok(exe)
}

fn default_update_state() -> AppUpdateState {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let target_res = resolve_self_update_target();
    let can_self_update = target_res.is_ok();
    let message = match target_res {
        Ok(_) => "Check GitHub Releases for the latest portable build".to_string(),
        Err(reason) => reason,
    };
    AppUpdateState {
        phase: "idle".to_string(),
        current_version: current,
        latest_version: None,
        update_available: false,
        applied_version: None,
        release_url: None,
        release_notes: None,
        asset_name: expected_asset_name().map(str::to_string),
        asset_size: 0,
        bytes_done: 0,
        speed_bps: 0,
        percent: None,
        can_self_update,
        message,
    }
}

fn snapshot_update_state() -> AppUpdateState {
    let mut guard = match UPDATE_STATE.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    guard.get_or_insert_with(default_update_state).clone()
}

fn mutate_and_emit<F>(app: &tauri::AppHandle, mutate: F) -> AppUpdateState
where
    F: FnOnce(&mut AppUpdateState),
{
    let snapshot = {
        let mut guard = match UPDATE_STATE.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        let state = guard.get_or_insert_with(default_update_state);
        mutate(state);
        state.clone()
    };
    let _ = app.emit("app-update-progress", &snapshot);
    snapshot
}

fn parse_semver(raw: &str) -> Option<(u64, u64, u64, Option<String>)> {
    let trimmed = raw
        .trim()
        .trim_start_matches('v')
        .trim_start_matches('V');
    if trimmed.is_empty() {
        return None;
    }
    let without_build = trimmed.split('+').next().unwrap_or("");
    let (core, pre) = match without_build.split_once('-') {
        Some((c, p)) if !p.is_empty() => (c, Some(p.to_string())),
        Some((c, _)) => (c, None),
        None => (without_build, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch, pre))
}

fn is_newer_version(current: &str, candidate: &str) -> bool {
    let (Some(cur), Some(cand)) = (parse_semver(current), parse_semver(candidate)) else {
        return false;
    };
    let cur_core = (cur.0, cur.1, cur.2);
    let cand_core = (cand.0, cand.1, cand.2);
    if cand_core != cur_core {
        return cand_core > cur_core;
    }
    // Same major.minor.patch: stable (None) is newer than a prerelease (Some(_)).
    match (cur.3, cand.3) {
        (Some(_), None) => true,
        (Some(a), Some(b)) => b > a,
        _ => false,
    }
}

fn parse_release_info(
    val: &serde_json::Value,
    expected_asset: Option<&str>,
) -> Result<ReleaseAssetInfo, String> {
    if val.get("draft").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Err("Latest GitHub release is marked as draft".to_string());
    }
    if val
        .get("prerelease")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return Err("Latest GitHub release is a prerelease".to_string());
    }
    let raw_tag = val
        .get("tag_name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Release metadata is missing tag_name".to_string())?;
    if parse_semver(raw_tag).is_none() {
        return Err(format!("Unsupported release version tag '{raw_tag}'"));
    }
    let version = raw_tag
        .trim_start_matches('v')
        .trim_start_matches('V')
        .to_string();

    let release_url = val
        .get("html_url")
        .and_then(|v| v.as_str())
        .filter(|u| u.starts_with(ALLOWED_RELEASE_PAGE_PREFIX))
        .map(str::to_string);

    let release_notes = val
        .get("body")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(600).collect::<String>());

    let mut asset_name = None;
    let mut download_url = None;
    let mut asset_size = 0u64;
    let mut sha256 = None;

    if let (Some(target_name), Some(assets)) = (
        expected_asset,
        val.get("assets").and_then(|v| v.as_array()),
    ) {
        for asset in assets {
            let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if name != target_name {
                continue;
            }
            let url = asset
                .get("browser_download_url")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if !url.starts_with(ALLOWED_DOWNLOAD_PREFIX) {
                return Err(format!(
                    "Rejected release asset URL outside official repository: {url}"
                ));
            }
            let size = asset.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
            let digest = asset
                .get("digest")
                .and_then(|v| v.as_str())
                .and_then(|d| d.strip_prefix("sha256:"))
                .filter(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
                .map(str::to_string);

            asset_name = Some(name.to_string());
            download_url = Some(url.to_string());
            asset_size = size;
            sha256 = digest;
            break;
        }
    }

    Ok(ReleaseAssetInfo {
        version,
        release_url,
        release_notes,
        asset_name,
        download_url,
        asset_size,
        sha256,
    })
}

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256_compress(state: &mut [u32; 8], block: &[u8; 64]) {
    let mut w = [0u32; 64];
    for (i, chunk) in block.as_chunks::<4>().0.iter().enumerate() {
        w[i] = u32::from_be_bytes(*chunk);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(w[i - 7])
            .wrapping_add(s1);
    }

    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(SHA256_K[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }

    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

fn sha256_reader<R: Read>(mut reader: R) -> Result<String, String> {
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let mut pending = [0u8; 64];
    let mut pending_len = 0usize;
    let mut total_bytes = 0u64;
    let mut buf = [0u8; 65536];

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("Failed reading file for SHA-256 verification: {e}"))?;
        if n == 0 {
            break;
        }
        total_bytes = total_bytes.saturating_add(n as u64);
        let mut offset = 0usize;
        if pending_len > 0 {
            let take = (64 - pending_len).min(n);
            pending[pending_len..pending_len + take].copy_from_slice(&buf[..take]);
            pending_len += take;
            offset += take;
            if pending_len == 64 {
                sha256_compress(&mut state, &pending);
                pending_len = 0;
            }
        }
        while offset + 64 <= n {
            let block: &[u8; 64] = buf[offset..offset + 64]
                .try_into()
                .map_err(|_| "Internal SHA-256 block framing error".to_string())?;
            sha256_compress(&mut state, block);
            offset += 64;
        }
        if offset < n {
            let rem = n - offset;
            pending[..rem].copy_from_slice(&buf[offset..n]);
            pending_len = rem;
        }
    }

    pending[pending_len] = 0x80;
    pending_len += 1;
    if pending_len > 56 {
        pending[pending_len..64].fill(0);
        sha256_compress(&mut state, &pending);
        pending_len = 0;
    }
    pending[pending_len..56].fill(0);
    let bit_len = total_bytes.wrapping_mul(8);
    pending[56..64].copy_from_slice(&bit_len.to_be_bytes());
    sha256_compress(&mut state, &pending);

    Ok(state.iter().map(|w| format!("{w:08x}")).collect())
}

pub(crate) fn sha256_file(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("Failed opening file for SHA-256: {e}"))?;
    sha256_reader(file)
}

fn has_expected_binary_magic(header: &[u8], is_windows: bool) -> bool {
    if is_windows {
        header.len() >= 2 && header[0] == b'M' && header[1] == b'Z'
    } else {
        header.len() >= 4 && &header[..4] == b"\x7fELF"
    }
}

fn verify_downloaded_binary(
    path: &Path,
    expected_size: u64,
    expected_sha256: Option<&str>,
) -> Result<(), String> {
    let meta = fs::metadata(path)
        .map_err(|e| format!("Failed inspecting downloaded binary: {e}"))?;
    let actual_size = meta.len();
    if actual_size < MIN_BINARY_BYTES {
        return Err(format!(
            "Downloaded file is unexpectedly small ({actual_size} bytes)"
        ));
    }
    if expected_size > 0 && actual_size != expected_size {
        return Err(format!(
            "Downloaded binary size mismatch ({actual_size} vs expected {expected_size} bytes)"
        ));
    }

    let mut file =
        File::open(path).map_err(|e| format!("Failed opening downloaded binary: {e}"))?;
    let mut magic = [0u8; 4];
    file.read_exact(&mut magic)
        .map_err(|e| format!("Failed reading downloaded binary header: {e}"))?;
    if !has_expected_binary_magic(&magic, cfg!(windows)) {
        return Err("Downloaded file is not a valid executable for this platform".to_string());
    }

    let expected_hex = expected_sha256.ok_or_else(|| {
        "Release asset is missing a valid SHA-256 digest — refusing unverified update".to_string()
    })?;
    let computed = sha256_file(path)?;
    if !computed.eq_ignore_ascii_case(expected_hex) {
        return Err(format!(
            "SHA-256 verification failed (expected {expected_hex}, got {computed})"
        ));
    }

    Ok(())
}

#[cfg(unix)]
fn replace_executable_platform(exe_path: &Path, verified_temp: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;

    let parent = exe_path
        .parent()
        .ok_or_else(|| "Executable has no parent directory".to_string())?;
    let file_name = exe_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Executable filename is not valid UTF-8".to_string())?;

    let stage_path = parent.join(format!(".{file_name}.update-{}.tmp", std::process::id()));
    if let Err(e) = fs::copy(verified_temp, &stage_path) {
        let _ = fs::remove_file(&stage_path);
        return Err(format!(
            "Cannot write update into {}: {e}",
            parent.display()
        ));
    }
    if let Err(e) = fs::set_permissions(&stage_path, fs::Permissions::from_mode(0o755)) {
        let _ = fs::remove_file(&stage_path);
        return Err(format!("Failed setting executable permissions: {e}"));
    }
    if let Err(e) = fs::rename(&stage_path, exe_path) {
        let _ = fs::remove_file(&stage_path);
        return Err(format!(
            "Failed replacing {}: {e}",
            exe_path.display()
        ));
    }
    Ok(())
}

#[cfg(windows)]
fn replace_executable_platform(exe_path: &Path, verified_temp: &Path) -> Result<(), String> {
    let parent = exe_path
        .parent()
        .ok_or_else(|| "Executable has no parent directory".to_string())?;
    let file_name = exe_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Executable filename is not valid UTF-8".to_string())?;

    let old_path = windows_old_exe_path(exe_path)
        .ok_or_else(|| "Failed to compute Windows rollback executable path".to_string())?;
    let _ = fs::remove_file(&old_path);

    let stage_path = parent.join(format!(".{file_name}.update-{}.tmp", std::process::id()));
    if let Err(e) = fs::copy(verified_temp, &stage_path) {
        let _ = fs::remove_file(&stage_path);
        return Err(format!(
            "Cannot write update into {}: {e}",
            parent.display()
        ));
    }

    if let Err(e) = fs::rename(exe_path, &old_path) {
        let _ = fs::remove_file(&stage_path);
        return Err(format!(
            "Cannot stage running executable {}: {e}",
            exe_path.display()
        ));
    }

    if let Err(e) = fs::rename(&stage_path, exe_path) {
        let _ = fs::rename(&old_path, exe_path);
        let _ = fs::remove_file(&stage_path);
        return Err(format!(
            "Failed activating updated executable (rolled back): {e}"
        ));
    }
    Ok(())
}

fn fetch_latest_release() -> Result<ReleaseAssetInfo, String> {
    let json = crate::installer::fetch_json_unconditional(GITHUB_LATEST_RELEASE_URL)?;
    parse_release_info(&json, expected_asset_name())
}

fn store_cached_release(info: ReleaseAssetInfo) {
    let mut guard = match CACHED_RELEASE.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    *guard = Some((info, Instant::now()));
}

fn read_cached_release() -> Option<ReleaseAssetInfo> {
    let guard = CACHED_RELEASE.lock().ok()?;
    let (info, stored_at) = guard.as_ref()?;
    if stored_at.elapsed() < RELEASE_CACHE_TTL {
        Some(info.clone())
    } else {
        None
    }
}

#[tauri::command]
pub fn get_app_update_state() -> AppUpdateState {
    snapshot_update_state()
}

#[tauri::command]
pub async fn check_app_update(app: tauri::AppHandle) -> Result<AppUpdateState, String> {
    let current_snap = snapshot_update_state();
    if matches!(current_snap.phase.as_str(), "downloading" | "verifying") {
        return Ok(current_snap);
    }

    mutate_and_emit(&app, |s| {
        s.phase = "checking".to_string();
        s.message = "Checking GitHub Releases…".to_string();
    });

    let app_bg = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let target_res = resolve_self_update_target();
        let can_self_update = target_res.is_ok();
        let target_err = target_res.err();

        match fetch_latest_release() {
            Ok(info) => {
                let has_asset = info.download_url.is_some();
                let effective_can_update = can_self_update && has_asset;
                store_cached_release(info.clone());

                mutate_and_emit(&app_bg, |s| {
                    s.latest_version = Some(info.version.clone());
                    s.release_url = info.release_url.clone();
                    s.release_notes = info.release_notes.clone();
                    s.asset_name = info.asset_name.clone();
                    s.asset_size = info.asset_size;
                    s.can_self_update = effective_can_update;
                    s.bytes_done = 0;
                    s.speed_bps = 0;
                    s.percent = None;

                    if s.applied_version.as_deref() == Some(info.version.as_str()) {
                        s.phase = "ready_to_restart".to_string();
                        s.update_available = false;
                        s.percent = Some(100.0);
                        s.message = format!(
                            "Updated to v{} — active on next launch (or restart now)",
                            info.version
                        );
                        return;
                    }

                    let baseline = s
                        .applied_version
                        .as_deref()
                        .unwrap_or(&s.current_version)
                        .to_string();

                    if is_newer_version(&baseline, &info.version) {
                        s.phase = "available".to_string();
                        s.update_available = true;
                        s.message = if effective_can_update {
                            format!("Reonucleus v{} is available", info.version)
                        } else if let Some(reason) = &target_err {
                            format!("v{} available ({reason})", info.version)
                        } else {
                            format!(
                                "v{} available, but no prebuilt asset matches this system",
                                info.version
                            )
                        };
                    } else {
                        s.phase = "up_to_date".to_string();
                        s.update_available = false;
                        s.message = format!("You're on the latest version (v{baseline})");
                    }
                })
            }
            Err(err) => mutate_and_emit(&app_bg, |s| {
                s.phase = "error".to_string();
                s.message = err;
            }),
        }
    })
    .await
    .map_err(|e| format!("Update check task failed: {e}"))
}

#[tauri::command]
pub fn install_app_update(app: tauri::AppHandle) -> Result<AppUpdateState, String> {
    if UPDATE_RUNNING.swap(true, Ordering::SeqCst) {
        return Ok(snapshot_update_state());
    }

    let initial = mutate_and_emit(&app, |s| {
        s.phase = "downloading".to_string();
        s.bytes_done = 0;
        s.speed_bps = 0;
        s.percent = Some(0.0);
        s.message = "Preparing Reonucleus update…".to_string();
    });

    thread::spawn(move || {
        let _guard = RunningGuard;

        let exe_path = match resolve_self_update_target() {
            Ok(p) => p,
            Err(err) => {
                mutate_and_emit(&app, |s| {
                    s.phase = "error".to_string();
                    s.can_self_update = false;
                    s.percent = None;
                    s.speed_bps = 0;
                    s.message = err;
                });
                return;
            }
        };

        let release = match read_cached_release() {
            Some(cached) => cached,
            None => match fetch_latest_release() {
                Ok(fetched) => {
                    store_cached_release(fetched.clone());
                    fetched
                }
                Err(err) => {
                    mutate_and_emit(&app, |s| {
                        s.phase = "error".to_string();
                        s.percent = None;
                        s.speed_bps = 0;
                        s.message = err;
                    });
                    return;
                }
            },
        };

        let baseline = {
            let snap = snapshot_update_state();
            snap.applied_version.unwrap_or(snap.current_version)
        };
        if !is_newer_version(&baseline, &release.version) {
            mutate_and_emit(&app, |s| {
                s.phase = if s.applied_version.is_some() {
                    "ready_to_restart".to_string()
                } else {
                    "up_to_date".to_string()
                };
                s.latest_version = Some(release.version.clone());
                s.update_available = false;
                s.percent = if s.applied_version.is_some() {
                    Some(100.0)
                } else {
                    None
                };
                s.speed_bps = 0;
                s.message = format!("Already up to date (v{baseline})");
            });
            return;
        }

        let Some(download_url) = release.download_url.clone() else {
            mutate_and_emit(&app, |s| {
                s.phase = "error".to_string();
                s.can_self_update = false;
                s.percent = None;
                s.speed_bps = 0;
                s.message = "No matching release asset found for this platform".to_string();
            });
            return;
        };

        mutate_and_emit(&app, |s| {
            s.phase = "downloading".to_string();
            s.latest_version = Some(release.version.clone());
            s.release_url = release.release_url.clone();
            s.release_notes = release.release_notes.clone();
            s.asset_name = release.asset_name.clone();
            s.asset_size = release.asset_size;
            s.bytes_done = 0;
            s.speed_bps = 0;
            s.percent = Some(0.0);
            s.message = format!("Downloading Reonucleus v{}…", release.version);
        });

        let temp = match crate::installer::TempDirGuard::create() {
            Ok(t) => t,
            Err(err) => {
                mutate_and_emit(&app, |s| {
                    s.phase = "error".to_string();
                    s.percent = None;
                    s.speed_bps = 0;
                    s.message = err;
                });
                return;
            }
        };
        let temp_bin = temp.path().join(
            release
                .asset_name
                .as_deref()
                .unwrap_or("reonucleus-update.bin"),
        );

        let version_for_cb = release.version.clone();
        let app_for_cb = app.clone();
        let mut progress_cb = |done: u64, total: u64, speed_bps: u64| {
            let pct = if total > 0 {
                Some(((done as f64 / total as f64) * 100.0).clamp(0.0, 100.0) as f32)
            } else {
                None
            };
            mutate_and_emit(&app_for_cb, |s| {
                s.phase = "downloading".to_string();
                s.bytes_done = done;
                if total > 0 {
                    s.asset_size = total;
                }
                s.speed_bps = speed_bps;
                s.percent = pct;
                s.message = format!("Downloading Reonucleus v{version_for_cb}…");
            });
        };

        if let Err(err) = crate::installer::download_url_with_progress(
            &download_url,
            &temp_bin,
            release.asset_size,
            false,
            Duration::from_secs(300),
            None,
            Some(&mut progress_cb),
        ) {
            mutate_and_emit(&app, |s| {
                s.phase = "error".to_string();
                s.percent = None;
                s.speed_bps = 0;
                s.message = err;
            });
            return;
        }

        mutate_and_emit(&app, |s| {
            s.phase = "verifying".to_string();
            s.speed_bps = 0;
            s.percent = Some(100.0);
            s.message = format!("Verifying SHA-256 & installing v{}…", release.version);
        });

        if let Err(err) = verify_downloaded_binary(
            &temp_bin,
            release.asset_size,
            release.sha256.as_deref(),
        ) {
            mutate_and_emit(&app, |s| {
                s.phase = "error".to_string();
                s.percent = None;
                s.speed_bps = 0;
                s.message = err;
            });
            return;
        }

        if let Err(err) = replace_executable_platform(&exe_path, &temp_bin) {
            mutate_and_emit(&app, |s| {
                s.phase = "error".to_string();
                s.percent = None;
                s.speed_bps = 0;
                s.message = err;
            });
            return;
        }

        mutate_and_emit(&app, |s| {
            s.phase = "ready_to_restart".to_string();
            s.applied_version = Some(release.version.clone());
            s.update_available = false;
            s.speed_bps = 0;
            s.percent = Some(100.0);
            s.message = format!(
                "Updated to v{} — takes effect on next launch, or restart now",
                release.version
            );
        });
    });

    Ok(initial)
}

#[tauri::command]
pub fn relaunch_app(app: tauri::AppHandle) -> Result<(), String> {
    let exe_path = startup_exe_path()?;
    if !exe_path.is_file() {
        return Err(format!(
            "Updated executable not found at {}",
            exe_path.display()
        ));
    }

    let mut cmd = Command::new(&exe_path);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(home) = dirs::home_dir() {
        if home.is_dir() {
            cmd.current_dir(home);
        }
    }

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP);
    }

    // Spawn the updated terminal window before tearing down current tabs so a
    // spawn error never kills the active session.
    cmd.spawn()
        .map_err(|e| format!("Failed to launch updated Reonucleus: {e}"))?;
    app.state::<crate::pty::PtyManager>().kill_all();
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn sha256_matches_nist_vectors() {
        assert_eq!(
            sha256_reader(Cursor::new(b"")).unwrap(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_reader(Cursor::new(b"abc")).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_reader(Cursor::new(
                b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
            ))
            .unwrap(),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn compares_semver_versions_accurately() {
        assert!(is_newer_version("0.3.4", "v0.3.5"));
        assert!(is_newer_version("0.9.9", "0.10.0"));
        assert!(is_newer_version("0.3.5-rc.1", "0.3.5"));
        assert!(!is_newer_version("0.3.4", "v0.3.4"));
        assert!(!is_newer_version("0.3.5", "v0.3.4"));
        assert!(!is_newer_version("0.3.5", "0.3.5-rc.1"));
        assert!(!is_newer_version("0.3.4", "not-a-version"));
    }

    #[test]
    fn parses_release_asset_and_enforces_github_origin() {
        let valid_json = serde_json::json!({
            "tag_name": "v0.3.5",
            "draft": false,
            "prerelease": false,
            "html_url": "https://github.com/bnckmnlt/reonucleus/releases/tag/v0.3.5",
            "body": "Release notes",
            "assets": [
                {
                    "name": "reonucleus-linux-x64",
                    "size": 5200000u64,
                    "digest": "sha256:b028adfba60a4a459281d61e34a218df323ae2ecda1b0a7999c27cc33c038d62",
                    "browser_download_url": "https://github.com/bnckmnlt/reonucleus/releases/download/v0.3.5/reonucleus-linux-x64"
                }
            ]
        });
        let info = parse_release_info(&valid_json, Some("reonucleus-linux-x64")).unwrap();
        assert_eq!(info.version, "0.3.5");
        assert_eq!(info.asset_size, 5200000);
        assert_eq!(
            info.sha256.as_deref(),
            Some("b028adfba60a4a459281d61e34a218df323ae2ecda1b0a7999c27cc33c038d62")
        );

        let evil_origin = serde_json::json!({
            "tag_name": "v0.3.5",
            "draft": false,
            "prerelease": false,
            "assets": [
                {
                    "name": "reonucleus-linux-x64",
                    "size": 5200000u64,
                    "browser_download_url": "https://evil.example/reonucleus-linux-x64"
                }
            ]
        });
        assert!(parse_release_info(&evil_origin, Some("reonucleus-linux-x64")).is_err());

        let draft = serde_json::json!({
            "tag_name": "v0.3.6",
            "draft": true,
            "prerelease": false,
            "assets": []
        });
        assert!(parse_release_info(&draft, Some("reonucleus-linux-x64")).is_err());
    }

    #[test]
    fn validates_elf_and_pe_magic_headers() {
        assert!(has_expected_binary_magic(b"\x7fELF\x02\x01", false));
        assert!(!has_expected_binary_magic(b"<!DOCTYPE html>", false));
        assert!(has_expected_binary_magic(b"MZ\x90\x00", true));
        assert!(!has_expected_binary_magic(b"\x7fELF", true));
    }

    #[test]
    fn detects_cargo_target_paths() {
        assert!(is_cargo_target_path(Path::new(
            "/home/user/repo/src-tauri/target/release/warp-term"
        )));
        assert!(is_cargo_target_path(Path::new(
            r"C:\repo\src-tauri\target\debug\warp-term.exe"
        )));
        assert!(!is_cargo_target_path(Path::new(
            "/home/user/.local/bin/reonucleus"
        )));
        assert!(!is_cargo_target_path(Path::new(
            r"C:\Users\dev\AppData\Local\Reonucleus\reonucleus.exe"
        )));
    }

    #[test]
    fn rejects_binary_without_sha256_digest() {
        let temp = crate::installer::TempDirGuard::create().unwrap();
        let bin_path = temp.path().join("mock-reonucleus.bin");
        let mut payload = vec![0u8; (MIN_BINARY_BYTES + 16) as usize];
        if cfg!(windows) {
            payload[0] = b'M';
            payload[1] = b'Z';
        } else {
            payload[..4].copy_from_slice(b"\x7fELF");
        }
        fs::write(&bin_path, &payload).unwrap();
        let expected_hash = sha256_reader(Cursor::new(&payload)).unwrap();

        assert!(verify_downloaded_binary(&bin_path, payload.len() as u64, None).is_err());
        assert!(verify_downloaded_binary(
            &bin_path,
            payload.len() as u64,
            Some(&expected_hash)
        )
        .is_ok());
    }

    #[test]
    fn strips_linux_deleted_exe_suffix() {
        assert_eq!(
            strip_deleted_exe_suffix(PathBuf::from("/home/user/.local/bin/reonucleus (deleted)")),
            PathBuf::from("/home/user/.local/bin/reonucleus")
        );
        assert_eq!(
            strip_deleted_exe_suffix(PathBuf::from("/home/user/.local/bin/reonucleus")),
            PathBuf::from("/home/user/.local/bin/reonucleus")
        );
    }
}
