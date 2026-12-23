<div align="center">
  <img src="./.design/logo/reonucleus-horizontal.svg" alt="Reonucleus" width="340" />

  <p><strong>Compact (~5.5 MB) native Rust + Tauri v2 smart terminal with nested binary-split tiling, adaptive high-refresh smooth scrolling, subscription-free local AI, and SHA-256 verified self-updates across Linux and Windows.</strong></p>

  <p>
    <a href="https://github.com/bnckmnlt/reonucleus/actions/workflows/release.yml"><img src="https://github.com/bnckmnlt/reonucleus/actions/workflows/release.yml/badge.svg" alt="Release CI" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/platform-Linux%20%7C%20Windows-1f6feb.svg" alt="Linux and Windows" />
    <img src="https://img.shields.io/badge/Tauri-v2-24c8db.svg" alt="Tauri v2" />
  </p>

  <p>
    <a href="#why-reonucleus">Why Reonucleus</a> &nbsp;/&nbsp;
    <a href="#core-terminal-workflows">Workflows</a> &nbsp;/&nbsp;
    <a href="#keyboard-shortcuts">Shortcuts</a> &nbsp;/&nbsp;
    <a href="#quick-start">Quick Start</a> &nbsp;/&nbsp;
    <a href="./docs/PRODUCT.md">Product Guide</a> &nbsp;/&nbsp;
    <a href="./SECURITY.md">Security</a> &nbsp;/&nbsp;
    <a href="./CHANGELOG.md">Changelog</a>
  </p>
</div>

---

## Why Reonucleus?

Modern developer workflows bounce constantly between nested splits, long AI coding CLI sessions (`agy`, `claude`, `codex`), fuzzy directory jumps, and quick shell prompts—yet most terminals force a trade-off between heavyweight Electron apps or bare-bones emulators that need manual tmux/Zellij wiring on Linux and break on Windows.

**Reonucleus** ships as a single portable ~5.5 MB native binary with zero Electron bloat, pairing Rust PTY speed with first-class cross-platform overlays and local AI out of the box:

| Capability | Traditional Terminal Setup | Reonucleus |
| :--- | :--- | :--- |
| **PTY Engine &amp; Display Sync** | Fixed-cadence redraws, Electron RAM overhead, or OS-specific PTY quirks | Native Rust `portable-pty` (Unix PTY &amp; Windows ConPTY) + `@xterm/addon-canvas` 2D texture-atlas rendering with FNV-1a row-level dirty-span diffing &amp; row-batched clipping, zero-copy UTF-8 bursts (`0ms` interactive echo, `128 KiB` burst batching), bounded `512`-slot FIFO input queue, and native `30–360 Hz` display refresh-rate matching |
| **Scrolling &amp; AI-CLI Ergonomics** | Broken emoji column drift (`12` vs `2`), choppy trackpad scroll, and TUI box-border copy clutter | Unicode 15 width tables + $O(N)$ DEC Mode `2026` sync frames, fractional `rAF`-coalesced smooth scrolling, `Ctrl+Click` web link, file (`:line`), and directory opening, context-aware AI CLI copy sanitization (verbatim in plain shells/`vim`/`nano`), deadlock-free Wayland/X11/Windows clipboard, and native image paste &amp; drag-and-drop |
| **Tiling &amp; Workspaces** | External `tmux`/Zellij config drift across Linux and Windows | Built-in nested binary-split tiling (`Alt+N` / `Alt+Shift+N`, `Ctrl+P` Pane &amp; `Ctrl+Shift+T` Tab chords), browser-style tab drag-to-split &amp; `480ms` hold-to-drag pane docking/swapping with interactive split dividers, auto-detected foreground CLI tab names &amp; icons (`agy` &rarr; `Antigravity`, `claude` &rarr; `Claude`, `nano` &rarr; `Nano`) with right-side faded directory badges, Lock Mode (`Ctrl+G`), resizable corner-pinnable floating scratchpad (`Alt+F`), and persistent renameable workspaces (`Ctrl+Shift+O`) with per-pane directory recovery |
| **Instant Overlays &amp; Search** | Slow uncached `$HOME` walks or external popup tools that break on Windows | Full 5,000-line scrollback search (`Ctrl+Shift+F`), metadata-cached `Ctrl+R` history, `Alt+Z` `zoxide`, and shared single-pass `$HOME` dir/file overlays (`Alt+C` / `Ctrl+T`) with zero-allocation keystroke filtering |
| **Local AI &amp; Self-Updates** | Requires paid API subscriptions and manual binary upgrades | Subscription-free local `ollama` (`qwen3:1.7b`) AI Command Bar (`Alt+A`) with private `0o600` secret-redacted **History** (`Ctrl+Shift+H`), headless background Tool Setup TUI, and FIPS 180-4 SHA-256 verified self-updates (`Settings → About`) |

---

## Core Terminal Workflows

1. **First-Run Headless Tool Setup** — Launch Reonucleus and let the minimizable background TUI monitor configure `ollama` + `qwen3:1.7b`, `starship`, `zoxide`, and `fzf` automatically with zero interactive installer popups.
2. **Shell Selection, Dynamic Tab Identity &amp; Persistent Workspaces** — Start freshly in `~/` on launch, pick your preferred auto-detected shell (Bash, Zsh, Fish, Nushell, PowerShell 7, Windows PowerShell, Git Bash, WSL, or `cmd`), watch tabs automatically update their name, icon (`Antigravity`, `Claude`, `Codex`, `Nano`, `Neovim`, etc.), and right-side faded directory badge (or customize icons via right-click), and jump into saved workspaces (`Ctrl+Shift+O`) that restore tabs, split geometry, and each pane&apos;s last directory.
3. **Nested Split Tiling, Drag-to-Split, Chord Modes &amp; Floating Scratchpad** — Carve nested binary splits via shortcuts (`Alt+N` / `Alt+Shift+N`, `Ctrl+P`), browser-style tab drag-to-split docking, or `480ms` stationary hold-to-drag pane swapping with scoped per-pane horizon glow; resize dividers interactively; `Ctrl+Click` URLs, local files (`:line`), or directories to open them safely; toggle **Lock Mode (`Ctrl+G`)** for full-screen TUIs; or pop open the corner-pinnable `Alt+F` scratchpad.
4. **Instant Fuzzy Navigation &amp; Full-Scrollback Search** — Search 5,000 lines of scrollback (`Ctrl+Shift+F`), pull previous commands (`Ctrl+R`), hop to recent `zoxide` folders (`Alt+Z`) or any `$HOME` folder (`Alt+C`), and insert file paths (`Ctrl+T`) without leaving the terminal.
5. **AI Command Bar &amp; AI-CLI Interoperability** — Hit `Alt+A` (or right-click selected output &rarr; **Enhance in AI…**) to enhance prompts, generate shell commands, or debug errors locally; copy cleanly from `agy`, `claude`, and `codex` without TUI chrome; and paste screenshots or drag files directly into any pane.
6. **Customization &amp; Atomic In-App Updates** — Tune 8 WCAG AA themes, opacity, Nerd Fonts, and portable JSON shortcuts in **Settings (`Alt+,`)**, and stay current with SHA-256 verified updates under **Settings &rarr; About**.

---

## AI Command Bar &amp; Headless Tool Setup

Configure providers anytime in **Settings (`Alt+,`) &rarr; Shell &amp; AI**:

- **Local Ollama (`qwen3:1.7b`) — Default (Zero Subscription)**: Works out of the box right after **Tool Setup** finishes. Detects both user and system-service (`ollama.service`) model stores, includes a `12s` zero-byte `/api/pull` stall watchdog, and falls back automatically to an IPv4-first resumable OCI download verified with FIPS 180-4 SHA-256 + `ollama create` import if IPv6 routes stall.
- **Developer AI CLIs (`agy`, `claude`, `auto`)**: Route **Enhance Prompt**, **Suggest Cmd**, or **Ask AI** through your installed CLI agent whenever preferred. All non-executed pastes and AI **Insert** actions strip bracketed-paste breakout sequences (`\x1b[200~`/`\x1b[201~`/`\x9b200~`/`\x9b201~`) and NUL bytes; **Run** is strictly gated on `Suggest Cmd` responses (`responseMode === "cmd"`).

---

## Keyboard Shortcuts

*(All major shortcuts can be customized with live conflict detection and portable JSON import/export in `Alt+,` &rarr; **Shortcuts**.)*

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+Shift+F` | Search full 5,000-line scrollback output (regex &amp; case toggles) |
| `Alt+T` / `Alt+←` `Alt+→` | New tab / Switch tabs |
| `Double-click tab` / `F2` / `Right-click tab` | Rename tab inline or open the 14-icon tab identity &amp; docking popover (auto-detects active CLI/app) |
| `Drag tab` / `Hold pane (480ms)` | Reorder tabs, dock vertical/horizontal multi-splits, swap split panes, extract tab, or move to Float |
| `Ctrl+Click` (`Cmd+Click`) | Open web URLs in default browser, directories in file manager, and local files (`:line:col`) safely |
| `Alt+N` / `Alt+Shift+N` | Split right / Split down |
| `Alt+H` / `Alt+L` | Focus previous / next split pane |
| `Alt+W` | Close active pane (or floating scratchpad) |
| `Ctrl+P` then `n`/`r`/`d`/`x`/`w`/`f`/`h`/`l` | Zellij-style Pane chord mode |
| `Ctrl+Shift+T` then `n`/`x`/`h`/`l`/`1-9` | Zellij-style Tab chord mode |
| `Alt+F` | Toggle floating scratchpad (`Ctrl+Scroll` resize, 4-corner pin) |
| `Ctrl+Shift+O` | Workspaces &amp; Sessions switcher (inline rename &amp; cwd recovery) |
| `Ctrl+G` | Toggle **Lock Mode** (forward all keys directly to TUI apps) |
| `Alt+A` (`Ctrl+Shift+H` inside bar) | AI Command Bar (**Enhance Prompt** / **Suggest Cmd** / **Ask AI**) &amp; private **AI History** |
| `Ctrl+R` | Fuzzy command history (Bash, Zsh, PowerShell PSReadLine) |
| `Alt+Z` / `Alt+C` | Recent directories (`zoxide`) / Browse directories under `$HOME` |
| `Ctrl+T` | Fuzzy file path picker |
| `Alt+,` / `Alt+?` (`F1`) | Settings / Shortcuts reference |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Context-aware copy (strips AI CLI chrome; verbatim in shells/editors) / Sanitized paste (text, images &amp; file drops) |
| `Ctrl+Alt+Shift+Q` | Emergency **Force Quit** (terminates all shell process trees immediately) |
| `Ctrl+D` | Send EOF to active shell (closes pane; exits app on final pane) |

---

## Tech Stack &amp; Architecture

- **Desktop Runtime**: [Tauri v2](https://v2.tauri.app/) (Rust 2021, `portable-pty` Unix PTY &amp; Windows ConPTY, strict CSP &amp; minimal window capabilities, bounded FIFO writer queue, pure-Rust FIPS 180-4 SHA-256 self-updater, and Windows `CREATE_NO_WINDOW` isolation)
- **Frontend**: React 18, TypeScript 5.7, Vite 6, `@xterm/xterm` 5.5 + `@xterm/addon-canvas` + `FitAddon` + `SearchAddon`, custom Unicode 15 cell-width provider, and tree-shaken DEV preview mocks
- **Design System**: `ui-sdk.dev × Warp` translucent glass &amp; solid surface tokens, 8 WCAG AA (`4.5:1`) theme presets, Nerd Font selector, and GPU-composited motion
- **Quality Gates**: `scripts/check-invariants.mjs` (manifest/tag parity, secret/JWT/credential leak scan, CSS glass/motion/`xterm`-canvas rules, `SECURITY.md` capability parity, PowerShell 5.1 safety, off-thread IPC &amp; `kill` bans), `scripts/test-frontend.mjs` (Unicode 15, shortcuts, session sanitization &amp; pinned `@xterm` contracts), `cargo test --locked`, and `cargo clippy --all-targets -- -D warnings` on Linux &amp; Windows CI

```text
React 18 + TypeScript Desktop UI (Vite 6 + @xterm/xterm 5.5 + CanvasAddon + FitAddon + SearchAddon)
  ├── Frameless Shell & Split Layout     (src/App.tsx, src/treeUtils.ts, src/themes.ts, src/shortcuts.ts)
  ├── Interactive Terminal Canvas        (src/components/TerminalPane.tsx, src/unicode15.ts — CanvasAddon, Unicode 15 & Mode 2026)
  ├── Floating Navigation & AI Overlays  (QuickOverlay.tsx, AiCommandBar.tsx, TerminalContextMenu.tsx, TabIdentityPopover.tsx, Select.tsx)
  ├── Lazy-Loaded Desktop Modals & Guard (SettingsModal.tsx, OnboardingModal.tsx, ErrorBoundary.tsx)
  └── Typed Dual-Runtime IPC Bridge      (src/tauriBridge.ts + DEV-only tree-shaken src/tauriPreviewMock.ts)
        │
        ▼
Tauri v2 Native Rust Core (src-tauri/src/ — ~5.5 MB LTO-stripped release binary)
  ├── main.rs         (Tauri v2 command router, WindowEvent::Destroyed teardown, --set-default/--restore-default flags)
  ├── pty.rs          (portable-pty Unix PTY / Windows ConPTY, bounded FIFO writer, 0ms/128 KiB coalescer, pty_get_pane_meta, guarded killpg/taskkill)
  ├── ai.rs           (Local Ollama HTTP/CLI + agy/claude backends, prompt modes & model validation)
  ├── ai_history.rs   (Mutex-serialized atomic 0o600 ai_history.json, O(n) 512 KB cap, PEM/JWT/token/kv secret redaction)
  ├── tools.rs        (30s TTL PATH/shell caches, Ollama manifest check, open_terminal_link, Wayland/X11/Windows clipboard & 0o600 image paste)
  ├── installer.rs    (Headless Linux & PowerShell 5.1+ installer, TUI events, SHA-256 IPv4 OCI & GitHub archive verifier)
  ├── updater.rs      (Pure-Rust FIPS 180-4 SHA-256 verifier, ELF/PE header guard, atomic swap & terminal-only relaunch)
  ├── history.rs      (Metadata-cached 2 MB tail history, zoxide, 15s shared single-pass $HOME walker)
  ├── config.rs       (Mutex-serialized async 0o600 config.json & sessions.json persistence, shortcut JSON export, allowlists)
  └── proc_util.rs    (Off-thread timeout-guarded subprocess runner with capped pipes & CREATE_NO_WINDOW)
```

---

## Quick Start

### Option 1: Prebuilt Portable Binaries (Recommended)

Download the latest release from **[GitHub Releases](https://github.com/bnckmnlt/reonucleus/releases/latest)**:

- **Linux (`x86_64`)**:
  ```bash
  chmod +x reonucleus-linux-x64
  mkdir -p ~/.local/bin
  mv reonucleus-linux-x64 ~/.local/bin/reonucleus
  reonucleus
  ```
- **Windows 10/11 (`x86_64`)**:
  - Download `reonucleus-windows-x64.exe` and double-click to launch (uses built-in Microsoft Edge WebView2—zero prerequisites required).

> **In-app updates**: From **`v0.3.5+`** onward, update directly inside **Settings (`Alt+,`) &rarr; About &rarr; Check for Updates** (or toggle **Automatic updates**).

#### Optional: Bind `Ctrl+Alt+T` on GNOME (Linux)

```bash
reonucleus --set-default      # Bind Ctrl+Alt+T without removing GNOME Terminal
reonucleus --restore-default  # Revert to your previous default terminal
```

### Option 2: Windows One-Click Source Installer

```powershell
git clone https://github.com/bnckmnlt/reonucleus.git
cd reonucleus
powershell -ExecutionPolicy Bypass -File .\install-windows.ps1
```

### Option 3: Build &amp; Verify from Source (Linux — Ubuntu/Debian)

```bash
sudo apt-get update && sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev
git clone https://github.com/bnckmnlt/reonucleus.git
cd reonucleus
npm ci

# Run invariants, TypeScript check, frontend unit tests, locked Cargo tests, and Clippy
npm run check

# Build frontend + fat-LTO Rust release binary and atomically install to ~/.local/bin/reonucleus
npm run install:local       # Production fat-LTO binary (~5.5 MB)
npm run install:local:fast  # Fast thin-LTO binary for local iteration
```

---

## Documentation

- [Product Overview &amp; Usage Guide](./docs/PRODUCT.md)
- [Brand &amp; Design System Guidelines](./docs/BRAND_GUIDELINES.md)
- [Security Policy](./SECURITY.md)
- [Contributing Guide](./CONTRIBUTING.md)
- [Changelog](./CHANGELOG.md)

---

## License

Released under the [MIT License](./LICENSE).
