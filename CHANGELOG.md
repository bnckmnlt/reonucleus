# Changelog

All notable changes to **Reonucleus** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
