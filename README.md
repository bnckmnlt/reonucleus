# Reonucleus

A compact (~4.7 MB), fast, cross-platform Rust + Tauri v2 smart terminal with nested binary-split tiling, glassmorphic ambient UI, instant overlays, full-scrollback search, and built-in AI assistance — built for **Linux** and **Windows**.

<p align="center">
  <img src=".design/logo/reonucleus-symbol.svg" width="96" alt="Reonucleus Split Nucleus Logo" />
</p>

## Features

- **Rust + Tauri v2 Native Engine**: Uses `portable-pty` (Linux PTY & Windows ConPTY) with a 32 KB UTF-8-safe read buffer and OS-native WebView (WebKitGTK / WebView2) — no Electron bloat.
- **Nested Binary Split Tiling & Persistent Workspaces**: True Zellij/tmux-style nested splits (`Ctrl+P` → `r` right, `d` down, `x` close, `w` float), tabs (`Alt+T`, `Alt+←`/`→`), and renameable persistent sessions (`Ctrl+Shift+O`, conflict-free with `Ctrl+O` expand in `agy`/`claude`) restored automatically across restarts.
- **Instant Overlays & Full-Scrollback Search**:
  - `Ctrl+Shift+F` — Search across the full 5,000-line scrollback buffer with match highlights, case-sensitive & regex toggles (never conflicts with `Ctrl+F` in `claude`/`agy`/`bash`)
  - `Ctrl+R` — Fuzzy command history (`~/.bash_history`, `~/.zsh_history`, PowerShell PSReadLine)
  - `Alt+Z` / `Alt+C` — Recent directories (`zoxide`) / Browse all directories under `$HOME`
  - `Ctrl+T` — Fuzzy file path picker
  - `Alt+F` — Centered floating scratchpad terminal pane
- **Built-in AI Command Bar (`Alt+A`)**: **Enhance Prompt**, **Suggest Cmd**, and **Ask AI** powered by default by headless local `ollama` (`qwen3:1.7b` fast reasoning model, no subscription required), with optional `agy` or `claude` CLI support — plus safe bracketed-paste **Insert** and **Run** (restricted to `Suggest Cmd` mode).
- **Customizable Appearance & Typography (`Alt+,`)**:
  - Translucent Glass vs Solid mode, Warp-style ambient gradient backdrop, custom accents, window corner radius, and 8 curated themes (`Obsidian Glass`, `Nordic Frost`, `Cyber Dusk`, `Solid Graphite`, `Daylight Paper`, `Cloudy Mist`, `One Dark`, `Retro CRT`) with WCAG AA TUI contrast (`minimumContrastRatio: 4.5`).
  - Nerd Font–compatible terminal font selector (`JetBrainsMono`, `FiraCode`, `CaskaydiaCove`, `GeistMono`, `MesloLGS`, `Hack`).
  - Rebindable keyboard shortcuts with live duplicate/conflict detection.
  - Auto-detected shell selector (Windows: PowerShell 7, Windows PowerShell, Git Bash, WSL, cmd; Linux: Bash, Zsh, Fish, Nushell).
- **Clipboard Image Paste, Silent Tool Setup & Self-Updater**: Native clipboard image paste (`Ctrl+V` / `Ctrl+Shift+V` / Right-Click Paste) and file drag-and-drop across AI CLIs (`agy`, `claude`, `codex`) and shells on Linux & Windows, silent background CLI setup (`ollama` + `qwen3:1.7b` without desktop GUI popups, `starship`, `zoxide`, `fzf`, and optional `claude`), and manual or automatic in-app updates in **Settings → About**.

## Security

Reonucleus is hardened for local desktop use:
- **Strict Content Security Policy (CSP)** enforced by Tauri (`script-src 'self'`, no external script execution).
- **Bracketed-paste sanitization**: Strips `\x1b[201~` / `\x9b201~` and bare `\r` on non-executed pastes/inserts to prevent paste-jacking escape breakouts.
- **Shell & CLI validation**: `pty_spawn` only accepts shells returned by `list_shells()`, `ollama_model` rejects leading `-` and unsafe characters, and directory jumps single-quote absolute paths (`cd -- '...'`).
- **Owner-only local files**: `config.json`, `sessions.json` (capped at 2 MB), and pasted clipboard temp PNGs (capped at 20 MB, created with `create_new(true)`, auto-pruned after 24h) use `0o600` permissions on Unix.
- **Non-blocking & Timeout-guarded Execution**: All clipboard, directory, history, and AI CLI subprocesses run off the main GUI thread with hard timeouts (`2.5s` clipboard/zoxide, `45s` AI), output size caps, sandboxed `agy` print mode, and emergency recovery (`Ctrl+Alt+Shift+Q` Force Quit, `Shift+Click` close, and right-click **Force Reset Pane**).
- **SHA-256 Verified Self-Updates**: In-app updates fetch exclusively from official GitHub Releases (`https://github.com/bnckmnlt/reonucleus/releases/download/`), verify exact file size, ELF/PE headers, and cryptographic SHA-256 digest before atomically replacing the binary without interrupting running shell sessions.
- **CI Guardrails**: GitHub Actions verifies manifest/tag version parity and runs `tsc --noEmit`, `vite build`, `cargo test --locked`, and `cargo clippy --all-targets -- -D warnings` on both Linux and Windows.

## Installation

### Prebuilt Portable Binaries (Recommended)
Download the latest binary from [GitHub Releases](https://github.com/bnckmnlt/reonucleus/releases):
- **Linux**: `reonucleus-linux-x64` (`chmod +x reonucleus-linux-x64 && mv reonucleus-linux-x64 ~/.local/bin/reonucleus`)
- **Windows**: `reonucleus-windows-x64.exe` (double-click to run — uses Windows 10/11 built-in WebView2, zero prerequisites required)

### Windows One-Click Build Installer
```powershell
git clone https://github.com/bnckmnlt/reonucleus.git
cd reonucleus
powershell -ExecutionPolicy Bypass -File .\install-windows.ps1
```

### Build from Source (Linux — Ubuntu/Debian)
```bash
sudo apt update && sudo apt install -y libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev
git clone https://github.com/bnckmnlt/reonucleus.git
cd reonucleus
npm ci && npm run build
cd src-tauri && cargo build --release
cp target/release/warp-term ~/.local/bin/reonucleus
```

### Optional: Bind `Ctrl+Alt+T` on GNOME (Linux)
```bash
reonucleus --set-default      # Bind Ctrl+Alt+T without removing GNOME Terminal
reonucleus --restore-default  # Revert to default terminal
```

## Keyboard Shortcuts

*(All major shortcuts can be rebound in `Alt+,` → **Shortcuts**.)*

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+F` | Search terminal scrollback output |
| `Alt+T` / `Alt+←` `Alt+→` | New tab / Switch tabs |
| `Alt+N` / `Alt+Shift+N` | Split right / Split down |
| `Ctrl+P` then `r`/`d`/`x`/`w`/`h`/`l` | Zellij-style Pane chord mode |
| `Ctrl+Shift+T` then `n`/`x`/`h`/`l`/`1-9` | Zellij-style Tab chord mode |
| `Alt+F` | Toggle floating terminal pane |
| `Ctrl+Shift+O` | Sessions switcher (with inline rename) |
| `Ctrl+G` | Toggle Lock mode (pass all keys to TUI apps) |
| `Alt+A` | AI Command Bar (`Enhance Prompt` / `Suggest Cmd` / `Ask AI`) |
| `Ctrl+R` | Fuzzy command history |
| `Alt+Z` / `Alt+C` | Recent directories (`zoxide`) / Browse all directories |
| `Ctrl+T` | Fuzzy file picker |
| `Alt+,` / `Alt+?` (`F1`) | Settings / Shortcuts reference |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy selection / Sanitized paste (text, images & file drops) |
| `Ctrl+Alt+Shift+Q` | Emergency Force Quit (terminates all shells immediately) |
| `Ctrl+D` | Close pane (exits app on last pane) |
