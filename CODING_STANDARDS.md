# Coding Standards (Review Checklist)

Read during code review (`magat` / PR review). Mechanical checks (`npm run check` / `scripts/check-invariants.mjs` / `scripts/test-frontend.mjs` / `scripts/fixtures/shortcuts-cases.json`) enforce manifest/tag parity, Wayland window visibility, PowerShell `&&` bans, CSS `transition: all`, `backdrop-filter` glass scoping, and xterm `<canvas>` animation/`will-change` bans, `SECURITY.md` capability parity, personal-path/JWT/credential leak scanning (including test files), external `kill`/`pkill`/`killall` subprocess bans, off-thread `async fn` `#[tauri::command]` handlers, TypeScript unused symbols, cross-language frontend unit & xterm contract tests, `cargo test --locked`, and Clippy `-D warnings`.

## 1. Cross-Platform `#[cfg]` Symmetry (`src-tauri/src/`)
- Gate every OS-specific helper, constant, and import with `#[cfg(unix)]`, `#[cfg(windows)]`, or `#[cfg(any(unix, test))]` so both `--bin` and `--tests` compile with zero `dead_code` or `unused_imports` warnings on Linux and Windows.
- Pass paths and URLs to Windows `powershell.exe` helpers through environment variables (`cmd.env(...)`) with semicolon-separated statements compatible with Windows PowerShell 5.1.

## 2. Async IPC Stream vs `invoke` Ordering (`src/`)
- When a Tauri command spawns background work and streams progress via `app.emit(...)`, guard the `invoke(...).then(...)` callback against overwriting newer event payloads that arrived before the `invoke` promise resolved.

## 3. Persisted `config.json` Default Migrations (`config.rs` & `tauriBridge.ts`)
- Changing a default in `AppConfig::default()` / `DEFAULT_CONFIG` must migrate untouched legacy factory values in `load_config()` so existing `~/.config/warp-term/config.json` files adopt the new default without clobbering intentional user customizations.

## 4. Compositor-Only UI Motion, Accessibility Live Regions & Terminal Lifecycle (`src/`)
- Transition explicit `transform` and `opacity` properties (`scale(0.96)` on `:not(:disabled):active`, `@media (hover: hover)` around hover washes, `overscroll-behavior: contain` and `contain: content` on scrollable overlays, `@media (prefers-reduced-motion: reduce)` fallbacks).
- Keep `role="status"` / `aria-live="polite"` containers pre-mounted in the DOM and update their text content rather than mounting them conditionally at announcement time so Orca/NVDA/VoiceOver never skip first announcements.
- On `@xterm/xterm` unmount, let `term.dispose()` tear down loaded addons (`CanvasAddon`, `FitAddon`, `SearchAddon`) inside a `setTimeout(..., 0)` macrotask so `Viewport`'s constructor `syncScrollArea` timer runs before `_renderer.value` is cleared.
- `@xterm/addon-canvas` (`0.7.0`) mounts 4 `<canvas>` layers (`_renderLayers`: `[0] TextRenderLayer`, `[1] SelectionRenderLayer`, `[2] LinkRenderLayer`, `[3] CursorRenderLayer`): never apply CSS `animation` or `will-change` to `.xterm-*-layer` canvases (causes continuous full-viewport CPU readbacks under `WEBKIT_DISABLE_DMABUF_RENDERER=1`), and keep `BufferLine` / `TextRenderLayer` adapter fields pinned and covered in `scripts/test-frontend.mjs`.
- Keep `position: fixed` drag overlays (`.drag-ghost-pill`) outside `contain: content` ancestors (`<main class="terminal-stage">`), pre-check layout measurement refs (`tabIndicatorRef`, `slotRectsRef`) before calling `setState` inside `useLayoutEffect` so React 18 concurrent lanes bail out cleanly, and pair pointer drag gestures with single-pointer WCAG 2.5.7 menu equivalents.

## 5. Ordered PTY I/O, Process Signaling & Mutex-Serialized Persistence (`pty.rs`, `config.rs` & `ai_history.rs`)
- Route per-session PTY writes through `spawn_ordered_pty_writer` (`512`-slot bounded FIFO channel) under `state.sessions.lock()`, and release `state.sessions.lock()` before calling `terminate_pty_session` so ConPTY/process teardown never stalls active panes.
- Terminate shell process trees via direct guarded POSIX `killpg(pgid, SIGHUP)` (`pgid > 1`, `!= self_pgid`, `!= self_pid`) on Unix and PID-guarded `taskkill.exe` (`pid > 4 && pid != self_pid`) on Windows—never spawn external `kill`/`pkill`/`killall` binaries.
- Serialize local JSON read-modify-write cycles (`config.json`, `sessions.json`, `ai_history.json`) behind dedicated mutexes off the UI thread and persist atomically via `0o600` `create_new(true)` temp files + `sync_all()` + `fs::rename` with symlink rejection on both loads and saves.
