# Changelog

All notable changes to **Reonucleus** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.13] - 2026-12-23

### Added
- **Browser-Style Draggable Tabs, Multi-Split Docking &amp; `480ms` Hold-to-Drag Panes**: Drag tabs horizontally in `.topbar` to reorder (with directional midpoint `computeTabReorderIndex` preventing oscillation across asymmetric tab widths) or downward onto `.terminal-stage` to dock into any pane&apos;s Left / Right / Top / Bottom split zone (`computeDockZone`, `dockSubtreeAtPane`), resize nested splits interactively via `.split-divider` (`ratio` clamped `[0.15, 0.85]`, double-click resets `50/50`), and hold left-click stationary (`< 4px`) for `480ms` inside any main terminal pane to swap panes (`swapLeavesInTree`), re-tile, extract to a new tab, or move to the unified multi-pane Floating Scratchpad (`Alt+F`)—paired with single-pointer WCAG 2.5.7 menu actions in `TerminalContextMenu` and `TabIdentityPopover`.
- **Dynamic Foreground App Tab Identity, Custom Icon Popover &amp; Right-Side Directory Badge**: Off-thread `pty_get_pane_meta` (`src-tauri/src/pty.rs`) inspects foreground PTY process groups on Linux (`tcgetpgrp` / `/proc/<pid>/stat` `tpgid`, `/proc/<fg>/comm` &amp; `cmdline`, plus `node`/`python`/`npx`/`uv` wrapper children) and child process trees on Windows (`CreateToolhelp32Snapshot`) alongside OSC titles to auto-label and iconify tabs for 35+ CLI tools (`agy` &rarr; `Antigravity`, `claude` &rarr; `Claude`, `codex` &rarr; `Codex`, `gemini` &rarr; `Gemini`, `ollama` &rarr; `Ollama`, `nano` &rarr; `Nano`, `nvim` &rarr; `Neovim`, `lazygit`, `btop`, `docker`, `cargo`, etc.), with a 14-icon `TabIdentityPopover` (right-click tab or click icon badge) and a compact right-faded working-directory badge (`[Icon] [Tab Name] [Directory] [Split Count]`).
- **`Ctrl+Click` Web Link, File &amp; Directory Opener**: Added `@xterm/xterm` `ILinkProvider` (`extractTerminalLinksFromLine`) and OSC 8 `Ctrl+Click` (`Cmd+Click` on macOS) activation (`open_terminal_link` in `src-tauri/src/tools.rs`) to open `http(s)://` URLs in the default browser, directories in the system file manager, and local/workspace-relative files (`:line:col` / `#L10` suffixes stripped automatically) in their default app across Linux and Windows.

### Changed
- **Scoped Per-Pane Horizon Ember Glow &amp; Native-Hz (`60–360 Hz`) Drag Pipeline**: Scoped `.pane-perimeter-horizon.is-armed` inside `.session-layer` (strictly below `.topbar`) to highlight only the active stage (`.is-stage`) or held split pane (`.is-subpane`) via four `14px` `.perimeter-glow-edge` linear-gradient strips and a finite `horizon-ember-ignite` (`forwards`) animation; pre-mounted `.drag-ghost-pill` under `.app-shell` (outside `<main class="terminal-stage">` `contain: content`) with synchronous `translate3d` pointer updates, edge-anchored `DragLayoutCache` bounds, `rAF`-coalesced floating corner resize, and paused metadata polling during active drags.

### Fixed
- **Hold-to-Drag vs. Drag-and-Hold Copy Compatibility &amp; Inactive-Tab Rename Stability**: Cancelled the `480ms` hold timer on `>= 4px` pointer movement or `term.onSelectionChange` so drag-and-hold copy selection never arms pane drag, while dispatching a guarded synthetic `mouseup` when hold-drag arms to prevent xterm.js selection leakage; guarded `TerminalPane` `rAF` `term.focus()` against `.tab-pill-rename-input` and pre-checked `tabIndicatorRef` / `slotRectsRef` before `useLayoutEffect` state updates to prevent React 18 nested update loops when double-clicking inactive tabs.

### Security
- **Hardened `open_terminal_link` Target Classification &amp; Executable Reveal Guard**: Enforced a `4 KB` cap and control-byte rejection, blocked arbitrary URI schemes (`javascript:`, `ms-msdt:`, remote `file://host/`), UNC paths (`\\server\share`, `//server/share`, `~//server/share`), and drive-relative paths, opened URLs without `cmd.exe` shell parsing (`ShellExecuteW` on Windows; `xdg-open`/`gio` with zombie reaping on Linux), revealed executables/scripts/shortcuts/installers and Unix `0o111` binaries (checked across both symlink and `canonicalize()` target extensions) in the file manager instead of executing them, and enforced `TabIconId` allowlists, split `ratio` clamping, and `<= 64` deduped IDs / `8 KB` `/proc` cmdline caps in `pty_get_pane_meta`.

## [0.3.12] - 2026-12-21

### Changed
- **Fullscreen &amp; AI-CLI Harness `CanvasAddon` Fast-Path (`3.3×` Lower CPU)**:
  - Added 32-bit FNV-1a row-level dirty-span diffing (`hashBufferRowData` / `diffRowRangeByHash` over `BufferLine._data`, `_combined`, and `_extendedAttrs`), once-per-row `ctx.clip()` batching, and null/space cell skipping inside `@xterm/addon-canvas`'s `TextRenderLayer`, cutting fullscreen (`1920×1080` at `14px`) Ink/TUI (`agy`, `claude`, `codex`) rendering load by `3.3×` while invalidating automatically on resize, reset, texture-atlas clear, transparency toggle, search decorations, and text selection changes.
  - Removed continuous CSS `opacity` animation and `will-change: opacity` from full-viewport `<canvas class="xterm-cursor-layer">` (using `CanvasAddon`'s single-cell `CursorRenderLayer` blink with `prefers-reduced-motion` awareness and `0` redraws when TUIs emit `DECTCEM ?25l`), eliminating `76–106%` idle `WebKitWebProcess` CPU on `144 Hz` Linux Wayland (`WEBKIT_DISABLE_DMABUF_RENDERER=1`).
  - Added `15ms` (`>= 2 KB`) heavy-burst frame pacing with immediate keystroke/paste echo bypass and allocation-free `Map` flushing, and disabled `allowTransparency` automatically on opaque `Solid` surfaces without ambient gradients.
- **Full WCAG AA (`4.5:1`) Contrast &amp; Reverse-Video Fidelity on Glass Surfaces**: Updated `resolveXtermTheme` to supply each preset's true base swatch hex while keeping `allowTransparency` active on glass surfaces—restoring `minimumContrastRatio: 4.5`, crisp `\x1b[7m` reverse-video foregrounds (`nano`, `less`, `htop`), and accurate selection blending across both dark and light glass themes (`Daylight Paper`, `Cloudy Mist`).
- **Top-Panel Overlay Clarity &amp; Compact Tab Auto-Scroll**: Anchored quick-overlay backdrops (`Ctrl+Shift+O`, `Ctrl+R`, `Alt+C`, `Alt+Z`, `Ctrl+T`) below `--topbar-height` so the active workspace beacon/horizon streak and window controls stay crisp and interactive, and auto-scrolled active `.tab-pill` items into view on narrow (`<= 640px`) windows.

### Fixed
- **Clean Search Dismissal &amp; Screen-Reader Announcements**: Cleared xterm match selection highlights when closing `Ctrl+Shift+F`, added a pre-mounted `role="status"` `"No matches found"` live region for terminal search, and added explicit `Install <tool>` accessible labels to Onboarding setup checkboxes.

### Security
- **Session/Tab Label Sanitization, Pane Caps &amp; Mechanical Contract Guards**:
  - Added `sanitizeSessionLabel` and hardened `parseSavedSessions` / `isValidSplitNode` to strip C0/C1/DEL control characters, clamp session (`64`) and tab (`48`) titles by Unicode code points, enforce printable-ASCII IDs and split-tree depth (`<= 16`), and cap restored panes at `48` (`< MAX_PTY_SESSIONS`).
  - Pinned `@xterm/xterm` (`5.5.0`) and `@xterm/addon-canvas` (`0.7.0`) exactly, added headless `Terminal` + `CanvasAddon` structural contract tests (`scripts/test-frontend.mjs`), and added Check #10 (`xterm` `<canvas>` animation/`will-change` ban) and Check #11 (`SECURITY.md` capability parity) to `scripts/check-invariants.mjs`.

## [0.3.11] - 2026-12-20

### Added
- **Inline Tab Renaming (`Double-click` / `F2`)**: Double-click any shell tab (or press `F2` while focused on a tab) to rename it in place (`Enter` or blur saves, `Escape` cancels, global terminal shortcuts guarded while typing). Long custom names truncate cleanly with ellipsis at `132px` while preserving full tooltips and automatic persistence in `sessions.json`.

### Changed
- **Intrinsic Horizon Top Panel &amp; Smooth Light-Streak Indicators**:
  - Removed resting boxed containers from the workspace switcher, tabs, and right-side actions (`Split`, `Float`, `AI`, `Settings`) while keeping `.window-controls` untouched and preserving exact vertical alignment across the `44px` header (`contain: layout style`, zero `backdrop-filter`, zero idle animations).
  - Sculpted active shell tabs with an `18×18px` luminous prompt-glyph micro-badge, semibold typography, whisper-fine inactive tab separators, and neutral inactive split-count pills so only the active tab's split badge carries accent color.
  - Replaced static tab underlines and solid split-pane top bars with a GPU-accelerated sliding cosine-tapered horizon light streak (`.topbar-tab-indicator` with bounded radial upward bloom), an understated `1.5px` split-pane horizon filament, and a naturally fading radial workspace beacon and bottom horizon streak.

### Fixed
- **Previous-Tab Selection on Close (`5 → 4 → 3 → 2 → 1`)**: Fixed `removePaneById` (triggered by `Ctrl+D` / `exit` / last-pane exit) and `handleCloseTab` to always activate and focus the immediately preceding tab (`Math.max(0, idx - 1)`) instead of jumping back to the first tab.

## [0.3.10] - 2026-12-20

### Added
- **Application-Layer Display Refresh Rate Matching (`30–360 Hz`)**: Automatically measures the active monitor's native `requestAnimationFrame` cadence (re-synced on window `focus` and `resize` when moving across displays, with zero OS or system-level modifications) and adapts both the Rust PTY burst coalescer (`3ms` @ 60 Hz &rarr; `2ms` @ 90 Hz &rarr; `1ms` @ 120–360 Hz via `set_display_refresh_rate`) and the frontend DEC Mode `2026` frame-hold window (`~2` native frames: `33ms` @ 60 Hz &rarr; `17ms` @ 120 Hz &rarr; `14ms` @ 144 Hz &rarr; `12ms` @ 240 Hz).
- **Smooth Terminal & AI CLI Scrolling**: Enabled `@xterm/xterm` `smoothScrollDuration: 110` (disabled automatically under `prefers-reduced-motion: reduce`), added a fractional pixel wheel accumulator (`accumulateWheelLines`) with `rAF`-coalesced scroll flushing for trackpads and high-DPI mice, and replaced the `80ms` `setInterval` drag edge-scroller with a native `rAF` delta-time loop.

### Changed
- **Cross-Platform Startup, PTY I/O & Overlay Performance**:
  - Removed eager 4 MB shell history reads on app startup (`Ctrl+R` loads on demand) and replaced the legacy startup Ollama TCP probe in `config.rs` with a local manifest check (`has_ollama_model_manifest`).
  - Added 30-second TTL caches for `resolve_tool_binary` and `list_shells_sync` (invalidated automatically when Tool Setup finishes), metadata-keyed (`size + mtime`) caching for `load_history`, and a 15-second single-pass `walk_home_both` cache shared between `Alt+C` (`list_dirs`) and `Ctrl+T` (`list_files`).
  - Added zero-copy UTF-8 decoding (`decode_utf8_owned`), raised PTY burst coalescing to `128 KiB` (keeping `<1 KB` interactive echoes at `0ms`), guarded `extract_osc_cwd` behind `data.contains("\x1b]")`, converted `pty_write` to a synchronous ~100ns in-memory FIFO `try_send` bypassing JS roundtrip serialization, moved DEC Mode `2026` scanning to incremental $O(N)$ per-chunk tracking, and throttled hidden-tab writes to `120ms` / `128 KiB` with immediate flush on tab switch.
  - Memoized `QuickOverlay` with pre-deduplicated, pre-lowercased `baseRows` for zero-allocation keystroke filtering, and added CSS `contain: layout style paint` on `.terminal-xterm-host` plus `will-change: opacity` on `.xterm.focus .xterm-cursor-layer`.
- **Dead Code & Orphaned Asset Cleanup**: Removed 4 unreferenced logo exploration drafts (`.design/logo/concept-{a,b,c}.svg`, `concepts.svg`), unused `PaneItem` type in `src/types.ts`, 5 unused CSS selectors in `src/styles.css`, and synced icon references in `docs/BRAND_GUIDELINES.md`.
- **Open-Source Documentation Polish**: Aligned `README.md` layout, badges, comparison table, tech stack, and navigation conventions with standard release presentation.

### Fixed
- **Eliminated Background Re-Render & Disk `sync_all()` Storms**: Fixed `ptyGetCwds` polling (`3s` interval) to return the existing `sessions` reference unchanged when no CWD changed, relaxed `sessions.json` save debounce to `1.2s` with payload deduplication and retry on transient error, and fixed `walk_home_entries` early-exit (`continue` &rarr; `break`) on limit/timeout.
- **Reduced Hangs & Forced Quits**: Hardened `PtyManager::kill_all` with a bounded `200ms` lock retry loop so transient locks never silently skip terminating child shells, wired `WindowEvent::Destroyed` PTY teardown in `main.rs`, moved `pty_get_cwds` off the main UI thread (`async fn` + `spawn_blocking` releasing `sessions.lock()` before `/proc` I/O), and cleaned up lingering module-level timers, `activeDropPaneId`, and `ptyWriteEpochs` on pane unmount/kill.

### Security
- **PTY Bounds, Symlink Guards & Paste Sanitization**: Enforced a `1 MiB` per-write payload cap, printable-ASCII session ID validation (`<= 128` bytes), and a `64`-session active cap in `pty.rs`; refused symlink overwrites when installing managed tools into `~/.local/bin/` (`installer.rs`); refused symlink deletion on Windows `.old` cleanup and added `/target/release-local/` to `is_cargo_target_path` (`updater.rs`); and hardened `sanitizeBracketedPaste` to strip `\x1b[200~`, `\x9b200~`, and NUL bytes.

## [0.3.9] - 2026-12-19

### Added
- **2D Texture-Atlas `CanvasAddon` Renderer (`@xterm/addon-canvas`)**: Upgraded terminal panes from DOM row mutations to `@xterm/addon-canvas` (`0.7.0`) with transparent background blending, WCAG AA `minimumContrastRatio: 4.5`, smooth GPU-composited cursor pulse (`.xterm.focus .xterm-cursor-layer`), automatic texture-atlas clearing on font changes, StrictMode-safe deferred unmount disposal, and safe DOM fallback.
- **Mechanical Off-Thread IPC & Cross-Language Shortcut Guardrails**: Added invariant Check #9 in `scripts/check-invariants.mjs` banning synchronous `#[tauri::command]` disk/process handlers, a shared `scripts/fixtures/shortcuts-cases.json` fixture validated by both `cargo test` and `scripts/test-frontend.mjs`, and a fast `[profile.release-local]` thin-LTO profile (`npm run install:local:fast`).

### Changed
- **Production Bundle Tree-Shaking & Modular AI History**: Extracted browser-only preview mocks into `src/tauriPreviewMock.ts` behind `import.meta.env.DEV` (tree-shaking 100% of preview mocks out of production Tauri builds) and extracted `src-tauri/src/ai_history.rs` from `config.rs` with $O(n)$ running byte-cap trimming.
- **Memoized Panes & Bounded Session History**: Wrapped `TerminalPane` and `AiCommandBar` in `React.memo` with stable `App.tsx` callbacks and capped in-memory `sessionCommands` at `200` entries.

### Fixed
- **Ordered FIFO PTY Input Queue (`spawn_ordered_pty_writer`)**: Replaced concurrent per-call `spawn_blocking` PTY writes with a bounded (`512`-slot) dedicated per-session writer channel plus per-pane epoch-fenced frontend `ptyWrite` chaining so rapid typing and multi-chunk `2 KB` pastes never interleave out of order.
- **Off-Thread Config, Session & PTY Spawn Commands + Mutex Serialization**: Moved `load_config`, `save_config`, `load_sessions`, `save_sessions`, `pty_spawn`, `pty_restart`, and `pty_kill` onto `tauri::async_runtime::spawn_blocking`, serialized `config.json` / `sessions.json` / `ai_history.json` read-modify-write cycles behind dedicated mutexes, and moved replaced-session teardown outside `state.sessions.lock()`.
- **Split-Chunk DEC Mode 2026 Detection, `640×400` AI Bar Clamping & Screen-Reader Live Regions**: Added a 7-byte sliding tail window (`scanSyncOutputState`) so Mode 2026 markers split across PTY read boundaries still buffer cleanly, clamped `.ai-bar-card` (`max-height: calc(100vh - 76px); overflow-y: auto`) so mode tabs remain reachable on `640×400` windows, pre-mounted persistent `role="status"` live regions across chord mode, AI Command Bar, and Shortcuts settings, and removed stale `11px` CSS token fallbacks.

### Security
- **Eliminated Static Test JWT Fixture & Hardened Secret Scanning**: Replaced static unit-test token strings with runtime-assembled fixtures (eliminating false-positive secret-scanner alerts), added standalone three-segment JWT (`eyJ...`) and extended vendor token prefix redaction (`Slack`, `PyPI`, `Groq`, `Replicate`) to `ai_history.rs`, and expanded Check #7 in `scripts/check-invariants.mjs` to block contiguous JWTs, vendor tokens, and hardcoded credential-assignment literals across all repository files (including tests).

## [0.3.8] - 2026-12-19

### Added
- **Unicode 15 Terminal Width Provider & DEC Mode 2026 Synchronized Output**: Added a zero-dependency `IUnicodeVersionProvider` (`src/unicode15.ts`) covering Unicode 15 `Emoji_Presentation=Yes`, `VS16`/`VS15` variation selectors, `ZWJ` clusters, skin-tone modifiers, and Regional Indicator flags alongside `DECRQM` (`CSI ? 2026 $ p`) and DEC Mode `2026` (`\x1b[?2026h`…`\x1b[?2026l`) frame buffering (`32ms` / `256 KB` cap), eliminating emoji cell-width drift (`📎 1` &rarr; `📎 2` instead of `12`) during differential TUI updates in `agy`, `claude`, and `codex`.
- **Keyboard Shortcuts Import & Export (`Settings → Shortcuts`)**: Added `reonucleus.shortcuts` v1 JSON export and import with native Linux (`zenity` / `~/Downloads` fallback) and Windows (`SaveFileDialog`) save flows, identical TypeScript/Rust modifier and key alias normalization, duplicate conflict warnings, and live accessibility status banners.
- **Compact Private AI Command Bar History (`Alt+A` / `Ctrl+Shift+H`)**: Added a collapsible **History** drawer to the AI Command Bar with `All`, `Enhance`, `Cmd`, and `Ask` mode filters, one-click recall, single-item delete, **Clear**, and automatic prompt input focus restoration after generation.
- **Automated Frontend Unit Test Suite**: Added `scripts/test-frontend.mjs` (bundled in-memory with `esbuild` and wired into `npm run check` and CI) covering Unicode 15 cell-width tables, shortcut JSON import/export validation, and TUI formatters.

### Fixed
- **Active & Hidden CLI Tab Freeze on Typography Changes**: Debounced PTY resize (`60ms`) with deduplicated `last_size` checks in `pty_resize`/`pty_spawn`, deferred hidden-tab metric re-measurement until visible, forced font cell measurement on `document.fonts.ready`, unlocked mouse-wheel scrollback recovery when `Buffer.resize()` reflows wrapped lines above `baseY` inside mouse-tracking CLIs, snapped user typing back to the live prompt without triggering on terminal auto-replies (`CPR`/`DA`/`DSR`/`DECRPM`), and retried `EINTR` cleanly in the PTY reader loop.
- **Linux Dev Watcher `ENOSPC` Guard**: Excluded `src-tauri/**` from Vite's dev watcher in `vite.config.ts` so `npm run dev` never exhausts Linux `inotify` watchers on `src-tauri/target/`.

### Security
- **Atomic `0o600` Secret-Redacted AI History (`ai_history.json`)**: Stored separately from `config.json` with `50`-entry and `512 KB` byte-eviction caps (`2,000`-char prompt / `6,000`-char response / `64`-char ID / `32`-char backend), redacting PEM private key blocks, API tokens, Bearer JWTs, and `api_key`/`secret`/`password` assignments before truncation, enforcing `symlink_metadata` rejection across `load_config`, `load_sessions`, and `load_ai_history`, and gating **Run** strictly on `responseMode === "cmd"` even when switching tabs after recalling `Enhance` or `Ask` history.
- **Hardened Shortcut Profile Import & Export**: Capped shortcut JSON imports at `64 KB`, enforced `Object.hasOwn` prototype-pollution defenses, rejected bare or `Shift`-only character bindings (preventing typing lockouts) and reserved `Ctrl+Alt+Shift+Q` (**Force Quit**), and persisted exported files atomically via `0o600` temp files with symlink rejection.

## [0.3.7] - 2026-12-18

### Added
- **Context-Aware AI CLI Copy Sanitizer (`pty_copy_text`)**: Automatically detects when the foreground process is an AI CLI (`agy`, `claude`, `codex`, `gemini`, `aider`, `goose`, `opencode`, `qwen`, `cline`) and strips TUI chrome—outer `│`/`┃` box borders, `(ctrl+o to expand)` / `(ctrl+r to expand)` hints, full-width horizontal rules, and leading/trailing padding—while preserving fenced code-block indentation. Plain terminal and editor (`vim`/`nano`) copies remain 100% verbatim.
- **Mechanical `kill` Binary Ban & Locked Cargo Tests**: Added invariant Check #8 in `scripts/check-invariants.mjs` rejecting `Command::new("kill" | "pkill" | "killall")` in non-test Rust code, added `--locked` to `npm run check`'s `cargo test`, and auto-configured `core.hooksPath .githooks` idempotently.

### Fixed
- **Stale Custom Shell Recovery**: `pty_spawn` now falls back cleanly to `default_shell()` if a saved custom shell path is uninstalled, and `TerminalPane` resets its spawn state and displays an inline error line if PTY creation fails.
- **Overlay Toggle & `$HOME` Walk Caching**: Closing `Ctrl+R`, `Alt+Z`, `Alt+C`, or `Ctrl+T` overlays no longer fires redundant IPC fetches, and `Alt+C` / `Ctrl+T` reuse a `10s` TTL cache to avoid repeated `$HOME` walks.
- **Truncated History Tail & AI Bar Race**: `read_tail_bytes` now discards partial leading lines when seeking past `2 MB` history files; `AiCommandBar` uses a monotonic request ID to ignore stale async responses and clears its copied-toast timer on unmount.
- **Dropdown Scrolling, Clamping & Error Boundary Contrast**: `<Select>` now ignores scroll events inside its own scrollable menu (`max-height: 240px`), clamps menu `left` inside the viewport, and `.error-boundary-btn.is-primary` uses theme `--color-accent` / `--color-accent-contrast` tokens.
- **Documentation Accuracy**: Updated the `README.md` architecture tree to match the actual `QuickOverlay.tsx`, `AiCommandBar.tsx`, and `TerminalContextMenu.tsx` components and added frontend pointers in `AGENTS.md`.

### Security
- **Cryptographic SHA-256 Verification for OCI & Tool Downloads**: Verified direct IPv4 Ollama OCI GGUF/template blobs with pure-Rust FIPS 180-4 SHA-256 (evicting corrupted cached blobs automatically) and enforced `https://github.com/` origin and optional SHA-256 digest checks on GitHub tool archives (`starship`, `zoxide`, `fzf`).
- **Atomic `0o600` Config & Session Persistence**: Replaced in-place truncating writes with `create_new(true)` `0o600` temp-file + `sync_all()` + atomic `fs::rename` (with symlink rejection) and added allowlist validation for `surface_style`, `cursor_style`, `ai_backend`, and hex `accent_override`.
- **Windows Process-Tree PID Guard**: Guarded Windows `taskkill.exe` against PID `<= 4` and self-PID before terminating child process trees.

## [0.3.6] - 2026-12-18

### Fixed
- **Prevent Linux Desktop Session Logout on Relaunch / Pane Close**: Replaced external `/usr/bin/kill -HUP -<pgid>` in `src-tauri/src/pty.rs`—where `procps-ng` `getopt_long` misparsed 6-digit PIDs starting with `1` (`100000..199999`) as `-1` (`kill(-1, SIGHUP)`)—with direct POSIX `killpg(pgid, SIGHUP)` strictly guarded against `<= 1`, self-PGID, and self-PID.
- **Safer Terminal-Only Relaunch (`relaunch_app`)**: Reordered `src-tauri/src/updater.rs` to launch the updated Reonucleus window in `$HOME` (`process_group(0)` on Unix, `CREATE_NEW_PROCESS_GROUP` on Windows) before tearing down active PTYs so a spawn error never closes open tabs, and stripped Linux `/proc/self/exe` `" (deleted)"` suffixes automatically.

### Changed
- **Clearer Relaunch Action Copy**: Renamed the post-update buttons from **Restart to Apply** / **Restart** to **Relaunch Terminal** / **Relaunch** to make clear that only the Reonucleus terminal window restarts—never the OS or desktop session.

## [0.3.5] - 2026-12-18

### Added
- **In-App SHA-256 Self-Updater (`Settings → About`)**: Added manual **Check for Updates** and optional **Automatic updates** powered by a pure-Rust FIPS 180-4 streaming SHA-256 verifier against GitHub Releases, staging portable Linux and Windows binaries atomically on disk without closing active shell sessions (with instant **Restart Now** or apply-on-next-launch).
- **Headless CLI Tool Installer & Live TUI Setup Monitor**: Automated non-intrusive background installation for `ollama` + `qwen3:1.7b` (no desktop GUI wizard popups), `starship`, `zoxide`, `fzf`, and optional `claude` across Linux and Windows PowerShell 5.1+, complete with a minimizable TUI progress monitor, live `% · MB/s` telemetry, `100ms` elapsed clock, and **Cancel** support.
- **Zero-Subscription Local AI Default**: Switched the default AI Command Bar (`Alt+A`) backend to local `ollama` (`qwen3:1.7b` fast reasoning model) so prompt enhancement, command suggestions, and AI queries work immediately out of the box without a paid CLI subscription (while retaining `agy`, `claude`, and `auto` options).
- **GitHub Documentation & Community Health Suite**: Added light/dark-adaptive horizontal brand lockup (`.design/logo/reonucleus-horizontal.svg`), overhauled `README.md`, user guides (`docs/PRODUCT.md`, `docs/BRAND_GUIDELINES.md`), `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, and `LICENSE`.
- **Automated Structured GitHub Release Notes**: Added `scripts/extract-release-notes.mjs` and wired `.github/workflows/release.yml` so every tagged release automatically publishes formatted changelog sections, asset installation instructions, and compare links.
- **Expanded Repository Invariants**: Added automated CSS `backdrop-filter` scoping enforcement (Check #6) and a personal-path / secret-token leak scanner (Check #7) to `scripts/check-invariants.mjs`.

### Changed
- **Adaptive Zero-Latency PTY Output Coalescer**: Tuned `src-tauri/src/pty.rs` to flush interactive `<1 KB` echoes immediately (`0ms`) while batching heavy output bursts in `3ms` / `64 KB` windows for smooth scrolling under load.
- **Code-Split Lazy Overlays**: Extracted pure tree/contrast utilities into `src/treeUtils.ts` and lazy-loaded `SettingsModal` and `OnboardingModal` to reduce initial startup bundle evaluation.
- **Unified Bounded Directory & File Walker**: Consolidated `$HOME` directory and file scanning in `src-tauri/src/history.rs` with a `1.8s` deadline, `2,500`-directory cap, and expanded skip list (`.venv`, `venv`, `__pycache__`, `.gradle`, `.m2`, `go`, `OneDrive`, `.Trash`).
- **Theme Ambient Gradients & Unified Branding**: Added bespoke ambient radial gradients for `Cloudy Mist`, `One Dark`, and `Retro CRT`, and unified `"Reonucleus"` CLI/capability branding across `src-tauri/` and frontend metadata.

### Fixed
- **WebKitGTK Blur & Idle Wakeups**: Removed full-window CPU `backdrop-filter` from `.app-shell` and converted `TerminalPane`'s permanent `40ms` edge-scroll interval into an on-demand timer with zero idle wakeups.
- **Ollama Pull IPv6 Stall & System Service Detection**: Added `/usr/share/ollama` and `/var/lib/ollama` + `GET /api/tags` model detection, a `12s` zero-byte `/api/pull` stall watchdog, and an IPv4-first (`curl -4`) resumable OCI GGUF download + `ollama create` fallback when IPv6 routes stall.
- **Orphaned PTY Child Processes**: Implemented full process-tree cleanup (`-pgid` `SIGHUP` on Unix, `taskkill /T /F` on Windows, plus detached reaping) whenever a pane closes.
- **Light & Accent Button Contrast**: Computed WCAG foreground contrast dynamically so primary action buttons stay legible across `Daylight Paper`, `Cloudy Mist`, and custom high-luminance accents.

### Security
- **Strict Self-Update Verification**: Enforced the `https://github.com/bnckmnlt/reonucleus/releases/download/` URL prefix allowlist, exact byte-length check, ELF (`\x7fELF`) / PE (`MZ`) header verification, mandatory 64-hex SHA-256 digest matching, and Windows `.old` rollback on failed swaps.
- **Private Resumable OCI Cache**: Moved resumable Ollama blob downloads out of world-readable `/tmp` into `dirs::cache_dir()/reonucleus/ollama-cache` created with `0o700` permissions and symlink rejection on Unix.
- **Automated Secret & Path Leak Prevention**: Scrubbed hardcoded local paths and enforced pre-commit + CI scanning against personal home paths, emails, private keys, and API tokens.

## [0.3.4] - 2026-12-17

### Fixed
- **Wayland Self-Paste Deadlock**: Eliminated terminal hangs when pasting text copied from AI CLIs (`agy`, `claude`, `codex`) back into CLIs by piping `wl-copy` with `Stdio::null()` and returning immediately after native clipboard writes.
- **Off-Thread Async Timeouts & Shell-Aware `cd`**: Moved clipboard, directory, history, and AI subprocesses off the UI thread via `proc_util::run_with_timeout`, added shell-aware directory quoting across POSIX/PowerShell/`cmd`/Nushell, and fixed Windows MSVCRT pipe quoting and `#[cfg(any(unix, test))]` compilation symmetry.

### Added
- **Emergency Recovery Controls**: Added `Ctrl+Alt+Shift+Q` (**Force Quit**), `Shift+Click` window close, and right-click **Force Reset Pane** to recover immediately from unresponsive shells.

## [0.3.3] - 2026-12-16

### Fixed
- **TUI Text Selection & Drag-Scroll Retention**: Preserved mouse text selections inside mouse-reporting TUIs (`agy`, `claude`, `codex`) and enabled continuous drag-selection while scrolling through terminal history.

## [0.3.2] - 2026-12-16

### Added
- **Native AI-CLI Image Paste & Drag-and-Drop**: Enabled pasting clipboard images (`Ctrl+V` / `Ctrl+Shift+V` / Right-Click Paste) and dragging image files directly into AI CLIs and shells on Linux and Windows.

### Changed
- **Conflict-Free Workspaces Shortcut**: Moved the Workspaces switcher to `Ctrl+Shift+O` so `Ctrl+O` remains available for expand actions inside `agy` and `claude`.
- **Settings & Overlay Polish**: Added CSS scroll containment to fix scroll lag in Appearance settings and standardized icon sizing across floating panel controls.

## [0.3.1] - 2026-12-16

### Added
- **Resizable & Corner-Pinnable Floating Scratchpad (`Alt+F`)**: Added `Ctrl+Scroll` and corner-drag resizing plus 4-corner pinning (top-left, top-right, bottom-left, bottom-right), resetting cleanly to default position and size on close.

## [0.3.0] - 2026-12-16

### Changed
- **Omakub-Style Session Startup & Directory Recovery**: Fresh launches start cleanly in `~/`, while switching to or reopening a saved workspace restores each pane's last recorded working directory.

## [0.2.9] - 2026-12-15

### Added
- **Ubuntu-Style Context Menu & TUI Copy/Paste**: Added right-click terminal menu (Copy, Paste, Send to AI Prompt, Split, Clear, Reset), mouse selection inside TUI apps, and native clipboard bridge support.

## [0.2.5] - 2026-12-15

### Fixed
- **Startup Hydration & Wayland Visibility (`0.2.5`–`0.2.8`)**: Resolved Wayland startup window-visibility deadlock, eliminated initial dark-gradient flash on launch, aligned chord pill opacity with window/floating opacity settings, desaturated theme presets for long-session comfort, and removed the legacy previous-command restore banner.

## [0.2.2] - 2026-12-15

### Security
- **Local Hardening & CI Guardrails (`0.2.2`–`0.2.4`)**: Enforced strict Tauri CSP, bracketed-paste escape sanitization, `list_shells()` allowlisting, `ollama_model` input validation, `0o600` config/sessions/temp-image permissions, full-scrollback search highlights, and `cargo clippy -- -D warnings` CI checks.

## [0.2.0] - 2026-12-15

### Added
- **Full-Scrollback Search, Custom Shortcuts & Nerd Fonts (`0.2.0`–`0.2.1`)**: Added `Ctrl+Shift+F` full-scrollback search with regex/case toggles, rebindable keyboard shortcuts with duplicate conflict detection, Nerd Font–compatible font selector, and `Cloudy Mist`, `One Dark`, and `Retro CRT` themes.

## [0.1.0] - 2026-12-15

### Added
- **Initial Cross-Platform Release (`0.1.0`–`0.1.3`)**: Built Reonucleus from scratch with Rust + Tauri v2 + React 18 + `@xterm/xterm` 5.5 for Linux and Windows—featuring nested binary-split tiling, Zellij-style chord modes, `ui-sdk.dev × Warp` glassmorphic UI, Split Nucleus branding, auto-detected shell selector, clipboard image paste, and persistent renameable workspaces.

[0.3.13]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.12...v0.3.13
[0.3.12]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.11...v0.3.12
[0.3.11]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.10...v0.3.11
[0.3.10]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.9...v0.3.10
[0.3.9]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.8...v0.3.9
[0.3.8]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.7...v0.3.8
[0.3.7]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.6...v0.3.7
[0.3.6]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.5...v0.3.6
[0.3.5]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/bnckmnlt/reonucleus/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/bnckmnlt/reonucleus/compare/v0.2.9...v0.3.0
[0.2.9]: https://github.com/bnckmnlt/reonucleus/compare/v0.2.8...v0.2.9
[0.2.5]: https://github.com/bnckmnlt/reonucleus/compare/v0.2.4...v0.2.8
[0.2.2]: https://github.com/bnckmnlt/reonucleus/compare/v0.2.1...v0.2.4
[0.2.0]: https://github.com/bnckmnlt/reonucleus/compare/v0.1.3...v0.2.1
[0.1.0]: https://github.com/bnckmnlt/reonucleus/releases/tag/v0.1.0
