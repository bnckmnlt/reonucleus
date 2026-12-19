<p align="center">
  <img src="./.design/logo/reonucleus-horizontal.svg" alt="Reonucleus" width="300" />
</p>

<h3 align="center">Compact Cross-Platform Rust + Tauri v2 Smart Terminal</h3>

<p align="center">
  A fast (~5.3 MB) native terminal with nested binary-split tiling, <strong>ui-sdk.dev &times; Warp</strong> glassmorphic UI, full-scrollback search, subscription-free local AI (<code>ollama</code> + <code>qwen3:1.7b</code>), and SHA-256 verified self-updates across <strong>Linux</strong> and <strong>Windows</strong>.
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> &bull;
  <a href="./docs/PRODUCT.md">Product Guide</a> &bull;
  <a href="#ai-command-bar--headless-tool-setup">AI &amp; Tool Setup</a> &bull;
  <a href="#keyboard-shortcuts">Shortcuts</a> &bull;
  <a href="./SECURITY.md">Security Policy</a> &bull;
  <a href="./CHANGELOG.md">Changelog</a>
</p>

---

## Why Reonucleus?

Modern developer workflows bounce constantly between nested splits, long AI coding CLI sessions (`agy`, `claude`, `codex`), fuzzy directory jumps, and quick shell prompts—yet most terminals force a trade-off between heavyweight Electron apps or bare-bones emulators that need manual tmux/Zellij wiring on Linux and break on Windows.

**Reonucleus** ships as a single portable ~5.3 MB native binary with zero Electron bloat, pairing Rust PTY speed with first-class cross-platform overlays and local AI out of the box:

| Capability | How Reonucleus Handles It |
| --- | --- |
| **Native Rust + ConPTY / Unix PTY Engine** | Built on `portable-pty` + `@xterm/addon-canvas` 2D texture-atlas rendering + OS-native WebViews (WebKitGTK / WebView2) with a bounded `512`-slot FIFO input writer (zero keystroke interleaving during pastes), an adaptive zero-latency output coalescer (`0ms` immediate flush for `<1 KB` interactive echoes, `3ms` / `64 KB` burst batching), and clean process-tree reaping (`killpg` `SIGHUP` / `taskkill /T /F`). |
| **Nested Binary-Split Tiling &amp; Persistent Workspaces** | True Zellij/Omakub-style nested splits (`Alt+N` / `Alt+Shift+N`, `Ctrl+P` Pane &amp; `Ctrl+Shift+T` Tab chord modes), borderless tabs, a resizable (`Ctrl+Scroll`) &amp; 4-corner-pinnable floating scratchpad (`Alt+F`), and renameable persistent workspaces (`Ctrl+Shift+O`) with per-pane directory recovery. |
| **Instant Overlays &amp; Full-Scrollback Search** | `Ctrl+Shift+F` searches the entire 5,000-line scrollback buffer with regex &amp; case toggles without clashing with `Ctrl+F` in CLIs; `Ctrl+R` (history), `Alt+Z` (`zoxide`), `Alt+C` (bounded `$HOME` dirs), and `Ctrl+T` (files) all render inside Reonucleus&apos;s own floating UI on both Linux and Windows. |
| **Subscription-Free Local AI Command Bar (`Alt+A`)** | **Enhance Prompt**, **Suggest Cmd**, and **Ask AI** run locally by default on `ollama` (`qwen3:1.7b` fast reasoning model)—no API key or subscription required—with optional `agy`, `claude`, and `auto` backends, a compact `0o600` secret-redacted **History** drawer (`Ctrl+Shift+H`), sanitized bracketed-paste **Insert**, and `Suggest Cmd`-guarded **Run**. |
| **Headless Tool Setup &amp; Live TUI Monitor** | Automatically detects and installs `ollama` + `qwen3:1.7b` (no desktop wizard popups), `starship`, `zoxide`, `fzf`, and optional `claude` silently in the background across Linux and Windows PowerShell 5.1+, with a minimizable live TUI monitor, Cancel support, and FIPS 180-4 SHA-256 verified IPv4 OCI &amp; GitHub archive downloads. |
| **AI-CLI Native Ergonomics &amp; Image Paste** | Unicode 15 emoji/VS16/ZWJ width tables + DEC Mode `2026` synchronized frame buffering (smooth differential TUI updates like `📎 1` &rarr; `📎 2` with live typography resize safety), context-aware AI CLI copy sanitization (strips `│`/`┃` TUI borders, `(ctrl+o to expand)` / `(ctrl+r to expand)` hints, rules, and outer padding inside `agy`, `claude`, `codex`, etc., while keeping plain shell and `vim`/`nano` copies verbatim), deadlock-free Wayland/X11/Windows clipboard bridge, continuous drag-scroll selection retention, Ubuntu-style right-click menu, and native clipboard image paste (`Ctrl+V` / `Ctrl+Shift+V`) &amp; file drag-and-drop. |
| **ui-sdk.dev &times; Warp Design System** | Translucent Glass vs. Solid mode, 8 WCAG AA–contrasted theme presets (`Obsidian Glass`, `Nordic Frost`, `Cyber Dusk`, `Solid Graphite`, `Daylight Paper`, `Cloudy Mist`, `One Dark`, `Retro CRT`), Nerd Font selector, rebindable shortcuts with conflict detection &amp; JSON import/export, and emergency recovery (`Ctrl+Alt+Shift+Q`). |
| **FIPS 180-4 SHA-256 Self-Updater** | Manual **Check for Updates** and optional **Automatic updates** in **Settings &rarr; About** verify official GitHub Release SHA-256 digests and ELF/PE headers before atomically staging the updated binary on disk—applying on next launch or via terminal-only **Relaunch Terminal** (`v0.3.6+`). |

---

## Core Terminal Workflows

0. **00 / First-Run Headless Tool Setup** — Launch Reonucleus and let the minimizable background TUI monitor configure `ollama` + `qwen3:1.7b`, `starship`, `zoxide`, and `fzf` automatically with zero interactive installer popups.
1. **01 / Shell Selection &amp; Persistent Workspaces** — Start freshly in `~/` on launch, pick your preferred auto-detected shell (Bash, Zsh, Fish, Nushell, PowerShell 7, Windows PowerShell, Git Bash, WSL, or `cmd`), or jump into a saved workspace (`Ctrl+Shift+O`) that restores tabs, split geometry, and each pane&apos;s last directory.
2. **02 / Nested Split Tiling, Chord Modes &amp; Floating Scratchpad** — Carve nested binary splits (`Alt+N` / `Alt+Shift+N` or `Ctrl+P` chord mode), toggle **Lock Mode (`Ctrl+G`)** when forwarding all shortcuts to full-screen TUIs, or pop open the corner-pinnable `Alt+F` scratchpad.
3. **03 / Instant Fuzzy Navigation &amp; Full-Scrollback Search** — Search 5,000 lines of scrollback (`Ctrl+Shift+F`), pull previous commands (`Ctrl+R`), hop to recent `zoxide` folders (`Alt+Z`) or any `$HOME` folder (`Alt+C`), and insert file paths (`Ctrl+T`) without leaving the terminal.
4. **04 / AI Command Bar &amp; AI-CLI Interoperability** — Hit `Alt+A` (or right-click selected output &rarr; **Enhance in AI…**) to enhance prompts, generate shell commands, or debug errors locally; copy cleanly from `agy`, `claude`, and `codex` without TUI chrome; and paste screenshots or drag files directly into any pane.
5. **05 / Customization &amp; Atomic In-App Updates** — Tune themes, opacity, Nerd Fonts, and custom shortcuts in **Settings (`Alt+,`)**, and stay current with SHA-256 verified updates under **Settings &rarr; About**.

For detailed workflows, Lock Mode behavior, and recovery controls, read **[`docs/PRODUCT.md`](./docs/PRODUCT.md)**.

---

## AI Command Bar &amp; Headless Tool Setup

Reonucleus supports both zero-subscription local inference and existing developer AI CLIs—configurable in **Settings (`Alt+,`) &rarr; Shell &amp; AI**:

1. **Local Ollama (`qwen3:1.7b`) — Default (Zero Subscription)**
   - Works out of the box right after **Tool Setup** finishes—no external API keys or paid subscriptions required.
   - Detects both user and system-service (`ollama.service`) model stores, includes a `12s` zero-byte `/api/pull` stall watchdog, and falls back automatically to an IPv4-first resumable OCI download verified with FIPS 180-4 SHA-256 + `ollama create` import if IPv6 routes stall.
2. **Developer AI CLIs (`agy`, `claude`, `auto`)**
   - Switch the AI backend to `agy`, `claude`, or `auto` (`PATH` auto-detect) whenever you prefer routing **Enhance Prompt**, **Suggest Cmd**, or **Ask AI** through your installed CLI agent.
   - All non-executed pastes and AI **Insert** actions strip bracketed-paste breakout sequences (`\x1b[201~` / `\x9b201~`) and bare `\r` newlines; **Run** is restricted strictly to `Suggest Cmd` mode.

---

## Architecture

```text
React 18 + TypeScript Desktop UI (Vite 6 + @xterm/xterm 5.5 + CanvasAddon + FitAddon + SearchAddon)
  ├── Frameless Shell & Split Layout     (src/App.tsx, src/treeUtils.ts, src/themes.ts, src/shortcuts.ts)
  ├── Interactive Terminal Canvas        (src/components/TerminalPane.tsx, src/unicode15.ts — CanvasAddon, Unicode 15 & Mode 2026)
  ├── Floating Navigation & AI Overlays  (QuickOverlay.tsx, AiCommandBar.tsx, TerminalContextMenu.tsx, Select.tsx)
  ├── Lazy-Loaded Desktop Modals & Guard (SettingsModal.tsx, OnboardingModal.tsx, ErrorBoundary.tsx)
  └── Typed Dual-Runtime IPC Bridge      (src/tauriBridge.ts + DEV-only tree-shaken src/tauriPreviewMock.ts)
        │
        ▼
Tauri v2 Native Rust Core (src-tauri/src/ — ~5.3 MB LTO-stripped release binary)
  ├── main.rs         (Tauri v2 command router, Linux --set-default/--restore-default flags, .old cleanup)
  ├── pty.rs          (portable-pty Unix PTY / Windows ConPTY, ordered FIFO writer queue, 0ms/3ms coalescer, guarded killpg/taskkill)
  ├── ai.rs           (Local Ollama HTTP/CLI + agy/claude backends, prompt modes & model validation)
  ├── ai_history.rs   (Mutex-serialized atomic 0o600 ai_history.json, O(n) 512 KB byte cap, PEM/JWT/token/kv secret redaction)
  ├── tools.rs        (Tool & Ollama service detection, Wayland/X11/Windows clipboard & 0o600 image paste, CLI copy sanitizer)
  ├── installer.rs    (Headless Linux & PowerShell 5.1+ installer, TUI events, SHA-256 IPv4 OCI & GitHub archive verifier)
  ├── updater.rs      (Pure-Rust FIPS 180-4 SHA-256 verifier, ELF/PE header guard, atomic swap & terminal-only relaunch)
  ├── history.rs      (2 MB tail-safe Bash/Zsh/PSReadLine history, zoxide, bounded 1.8s / 2,500-dir $HOME walker)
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

> **Upgrading from `v0.3.4` or earlier**: Download `v0.3.5` once to activate the built-in self-updater. From **`v0.3.5+`** onward, update directly inside **Settings (`Alt+,`) &rarr; About &rarr; Check for Updates** (or toggle **Automatic updates**).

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

### Option 3: Build from Source (Linux — Ubuntu/Debian)

```bash
sudo apt update && sudo apt install -y libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev
git clone https://github.com/bnckmnlt/reonucleus.git
cd reonucleus
npm ci
npm run install:local
```

### Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite frontend development preview server on port `1420` |
| `npm run build` | Type-check (`tsc --noEmit`) and build production frontend bundle into `dist/` |
| `npm run check` | Auto-configure `.githooks` and run repo/security invariants, `tsc --noEmit`, `node scripts/test-frontend.mjs`, `cargo test --locked`, and `cargo clippy --all-targets -- -D warnings` |
| `npm run install:local` | Build frontend + fat-LTO Rust release binary and atomically swap `~/.local/bin/reonucleus` |
| `npm run install:local:fast` | Build frontend + thin-LTO (`release-local`) Rust binary for fast local iteration |

---

## Keyboard Shortcuts

*(All major shortcuts can be customized with live conflict detection and JSON import/export in `Alt+,` &rarr; **Shortcuts**.)*

| Shortcut | Action |
| --- | --- |
| `Ctrl+Shift+F` | Search full 5,000-line scrollback output (regex &amp; case toggles) |
| `Alt+T` / `Alt+←` `Alt+→` | New tab / Switch tabs |
| `Alt+N` / `Alt+Shift+N` | Split right / Split down |
| `Alt+H` / `Alt+L` | Focus previous / next split pane |
| `Alt+W` | Close active pane (or floating scratchpad) |
| `Ctrl+P` then `n`/`r`/`d`/`x`/`w`/`f`/`h`/`l` | Zellij-style Pane chord mode |
| `Ctrl+Shift+T` then `n`/`x`/`h`/`l`/`1-9` | Zellij-style Tab chord mode |
| `Alt+F` | Toggle floating scratchpad (`Ctrl+Scroll` resize, 4-corner pin) |
| `Ctrl+Shift+O` | Workspaces &amp; Sessions switcher (with inline rename &amp; cwd recovery) |
| `Ctrl+G` | Toggle **Lock Mode** (forward all keys directly to TUI apps) |
| `Alt+A` (`Ctrl+Shift+H` inside bar) | AI Command Bar (**Enhance Prompt** / **Suggest Cmd** / **Ask AI**) &amp; private **AI History** drawer |
| `Ctrl+R` | Fuzzy command history (Bash, Zsh, PowerShell PSReadLine) |
| `Alt+Z` / `Alt+C` | Recent directories (`zoxide`) / Browse directories under `$HOME` |
| `Ctrl+T` | Fuzzy file path picker |
| `Alt+,` / `Alt+?` (`F1`) | Settings / Shortcuts reference |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Context-aware copy (strips AI CLI TUI chrome; verbatim in shells/editors) / Sanitized paste (text, images &amp; file drops) |
| `Ctrl+Alt+Shift+Q` | Emergency **Force Quit** (terminates all shell process trees immediately) |
| `Ctrl+D` | Send EOF to active shell (closes pane; exits app on final pane) |

---

## Documentation &amp; Release Governance

- **[Product Overview &amp; Usage Guide](./docs/PRODUCT.md)** — Full walkthrough of workspaces, tiling chords, Lock Mode, AI Command Bar, headless setup, and self-updates.
- **[Brand &amp; Design System Guidelines](./docs/BRAND_GUIDELINES.md)** — Split Nucleus vector lockups (`.design/logo/`), `ui-sdk.dev × Warp` semantic color tokens, 8 WCAG AA themes, and typography scale.
- **[Security Policy](./SECURITY.md)** — Tauri CSP, bracketed-paste sanitization, owner-only file &amp; cache isolation, SHA-256 self-update verification, and vulnerability reporting.
- **[Contributing Guide](./CONTRIBUTING.md)** — Linux &amp; Windows setup, cross-platform `#[cfg]` and UI performance rules, and pre-PR checks (`npm run check`).
- **[Changelog](./CHANGELOG.md)** — Structured release history (`v0.1.0` &rarr; `v0.3.9`).
- **[License](./LICENSE)** — Released under the MIT License.
