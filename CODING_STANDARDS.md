# Coding Standards (Review Checklist)

Read during code review (`magat` / PR review). Mechanical checks (`npm run check` / `scripts/check-invariants.mjs` / `scripts/test-frontend.mjs`) enforce manifest/tag parity, Wayland window visibility, PowerShell `&&` bans, CSS `transition: all` and `backdrop-filter` glass scoping, personal-path/secret leak scanning, external `kill`/`pkill`/`killall` subprocess bans, TypeScript unused symbols, frontend unit tests, `cargo test --locked`, and Clippy `-D warnings`.

## 1. Cross-Platform `#[cfg]` Symmetry (`src-tauri/src/`)
- Gate every OS-specific helper, constant, and import with `#[cfg(unix)]`, `#[cfg(windows)]`, or `#[cfg(any(unix, test))]` so both `--bin` and `--tests` compile with zero `dead_code` or `unused_imports` warnings on Linux and Windows.
- Pass paths and URLs to Windows `powershell.exe` helpers through environment variables (`cmd.env(...)`) with semicolon-separated statements compatible with Windows PowerShell 5.1.

## 2. Async IPC Stream vs `invoke` Ordering (`src/`)
- When a Tauri command spawns background work and streams progress via `app.emit(...)`, guard the `invoke(...).then(...)` callback against overwriting newer event payloads that arrived before the `invoke` promise resolved.

## 3. Persisted `config.json` Default Migrations (`config.rs` & `tauriBridge.ts`)
- Changing a default in `AppConfig::default()` / `DEFAULT_CONFIG` must migrate untouched legacy factory values in `load_config()` so existing `~/.config/warp-term/config.json` files adopt the new default without clobbering intentional user customizations.

## 4. Compositor-Only UI Motion & Overlay Performance (`src/styles.css`)
- Transition explicit `transform` and `opacity` properties (`scale(0.96)` on `:not(:disabled):active`, `@media (hover: hover)` around hover washes, `overscroll-behavior: contain` and `contain: content` on scrollable overlays, `@media (prefers-reduced-motion: reduce)` fallbacks).

## 5. Process Signaling & Atomic Local Persistence (`pty.rs` & `config.rs`)
- Terminate shell process trees via direct guarded POSIX `killpg(pgid, SIGHUP)` (`pgid > 1`, `!= self_pgid`, `!= self_pid`) on Unix and PID-guarded `taskkill.exe` (`pid > 4 && pid != self_pid`) on Windows—never spawn external `kill`/`pkill`/`killall` binaries.
- Persist local JSON state (`config.json`, `sessions.json`, `ai_history.json`) atomically via `0o600` `create_new(true)` temp files + `sync_all()` + `fs::rename` with symlink rejection on both loads and saves.
