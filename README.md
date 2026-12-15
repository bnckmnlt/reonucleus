# Reonucleus

A compact (~4.7 MB), fast, cross-platform Rust + Tauri v2 smart terminal with nested binary-split tiling, glassmorphic ambient UI, instant overlays, and built-in AI assistance — built for **Linux** and **Windows**.

<p align="center">
  <img src=".design/logo/reonucleus-symbol.svg" width="96" alt="Reonucleus Split Nucleus Logo" />
</p>

## Features

- **Rust + Tauri v2 Native Engine**: Uses `portable-pty` (Linux PTY & Windows ConPTY) with a 32 KB UTF-8-safe read buffer and OS-native WebView (WebKitGTK / WebView2) — no Electron bloat.
- **Nested Binary Split Tiling**: True Zellij/tmux-style nested splits (`Ctrl+P` → `r` right, `d` down, `x` close, `w` float) plus tabs (`Alt+T`, `Alt+←`/`→`) and named sessions (`Ctrl+O`).
- **Instant Glassmorphic Overlays**:
  - `Ctrl+R` — Fuzzy command history (`~/.bash_history`, `~/.zsh_history`, PowerShell PSReadLine)
  - `Alt+Z` — Recent directories via `zoxide`
  - `Alt+C` — Browse all directories under `$HOME`
  - `Ctrl+T` — Fuzzy file path picker
  - `Alt+F` — Centered floating scratchpad terminal pane
- **Built-in AI Command Bar (`Alt+A`)**: **Enhance Prompt**, **Suggest Cmd**, and **Ask AI** using your local `claude`, `ollama`, or `agy` CLI — with safe bracketed-paste **Insert** and **Run**.
- **Customizable Appearance (`Alt+,`)**: Translucent Glass vs Solid mode, Warp-style ambient gradient backdrop, 5 curated themes (`Obsidian Glass`, `Nordic Frost`, `Cyber Dusk`, `Solid Graphite`, `Daylight Paper`), custom accents, window radius, font size, padding, and WCAG AA TUI contrast (`minimumContrastRatio: 4.5`).
- **First-Launch Tool Setup**: Auto-detects `starship`, `zoxide`, `fzf`, `ollama`, and `claude` on Linux & Windows and installs selected tools in one click.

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
npm install && npm run build
cd src-tauri && cargo build --release
cp target/release/warp-term ~/.local/bin/reonucleus
```

### Optional: Bind `Ctrl+Alt+T` on GNOME (Linux)
```bash
reonucleus --set-default      # Bind Ctrl+Alt+T without removing GNOME Terminal
reonucleus --restore-default  # Revert to default terminal
```

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Alt+T` / `Alt+←` `Alt+→` | New tab / Switch tabs |
| `Alt+N` / `Alt+Shift+N` | Split right / Split down |
| `Ctrl+P` then `r`/`d`/`x`/`w`/`h`/`l` | Zellij-style Pane chord mode |
| `Ctrl+Shift+T` then `n`/`x`/`h`/`l`/`1-9` | Zellij-style Tab chord mode |
| `Alt+F` | Toggle floating terminal pane |
| `Ctrl+O` | Sessions switcher |
| `Ctrl+G` | Toggle Lock mode (pass all keys to TUI apps) |
| `Alt+A` | AI Command Bar (`Enhance Prompt` / `Suggest Cmd` / `Ask AI`) |
| `Ctrl+R` | Fuzzy command history |
| `Alt+Z` / `Alt+C` | Recent directories (`zoxide`) / Browse all directories |
| `Ctrl+T` | Fuzzy file picker |
| `Alt+,` / `Alt+?` (`F1`) | Settings / Shortcuts reference |
| `Ctrl+Shift+C` / `Ctrl+Shift+V` | Copy selection / Bracketed paste |
| `Ctrl+D` | Close pane (exits app on last pane) |
