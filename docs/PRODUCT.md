# Reonucleus Product Overview &amp; Usage Guide

**Reonucleus** is a compact (~5.5 MB), native cross-platform smart terminal for **Linux** and **Windows**, built with **Rust**, **Tauri v2**, **React 18**, and **`@xterm/xterm` 5.5** (`@xterm/addon-canvas` 2D texture-atlas renderer).

It pairs Zellij/Omakub-style keyboard ergonomics and nested binary-split tiling with a Warp-inspired translucent ambient interface (`ui-sdk.dev × Warp`), native AI-CLI interoperability (`agy`, `claude`, `codex`), subscription-free local AI assistance (`ollama` + `qwen3:1.7b`), and cryptographically verified in-app updates.

---

## 1. Core Design Principles

1. **Native Speed &amp; Tiny Footprint**: Uses OS-native WebViews (WebKitGTK on Linux, built-in WebView2 on Windows 10/11) paired with `@xterm/addon-canvas` 2D texture-atlas rendering (with smooth GPU-composited cursor pulse and automatic DOM fallback), application-layer native display refresh-rate matching (`30–360 Hz`), fractional `rAF`-coalesced smooth scrolling, Rust `portable-pty` (Unix PTY &amp; Windows ConPTY), a bounded `512`-slot ordered FIFO PTY input writer (preventing keystrokes from interleaving inside multi-KB pastes), off-thread async persistence, and an adaptive zero-copy UTF-8 output coalescer—`0ms` immediate flush for interactive `<1 KB` echoes and refresh-scaled (`1–3ms`) / `128 KiB` burst batching for high-throughput logs.
2. **Subscription-Free Local AI First**: The **AI Command Bar (`Alt+A`)** defaults to local `ollama` (`qwen3:1.7b` fast reasoning model) installed silently in the background—working on day one without requiring an external API key or paid CLI subscription, while optionally supporting `agy`, `claude`, or `auto` PATH detection.
3. **Zero Key-Conflict AI-CLI &amp; TUI Ergonomics**: Shortcuts are deliberately chosen so terminal tools (`agy`, `claude`, `codex`, `vim`, `nano`, `htop`) keep their native bindings (`Ctrl+F`, `Ctrl+O`, `Ctrl+C`, etc.), and every major shortcut can be rebound with live conflict detection.
4. **Cross-Platform Linux &amp; Windows Parity**: Every core workflow—nested splits, floating scratchpad, command history, fuzzy directory/file navigation, clipboard image paste, headless tool setup, and SHA-256 self-updates—works consistently on both Linux and Windows without relying on legacy external terminal popups.

---

## 2. Window Chrome, Tabs &amp; Persistent Workspaces

### Frameless Title Bar, Dynamic Tab Identity &amp; Shell Selector
- A single `44px` draggable frameless header hosts the smooth-fade **Workspace switcher** (`Ctrl+Shift+O`), sculpted borderless **Horizon Tabs** (`Alt+T`, `Alt+←` / `Alt+→`, inline rename via `Double-click` or `F2` with ellipsis truncation, GPU-accelerated sliding horizon light-streak indicator, and backward `5 → 4 → 3 → 2 → 1` focus on tab close), quick actions (**Split**, **Float**, **AI**, **Settings**), and native window controls.
- **Auto-Detected Foreground App Identity &amp; Custom Icon Popover**: When no custom override is set, tabs automatically adapt their title and icon to the active foreground CLI/app (`agy` &rarr; **Antigravity**, `claude` &rarr; **Claude**, `codex` &rarr; **Codex**, `gemini` &rarr; **Gemini**, `ollama` &rarr; **Ollama**, `nano` &rarr; **Nano**, `nvim` &rarr; **Neovim**, `lazygit`, `btop`, `docker`, `cargo`, etc.) and revert cleanly to `Shell N` at the prompt. Right-click any tab (or click its `18×18px` icon badge) to open the 14-icon **Tab Identity Popover** (`Auto` + 13 semantic icons), **Rename Tab (`F2`)**, **Reset Name &amp; Icon to Auto**, dock into the active tab, or reorder left/right.
- **Right-Side Faded Directory Badge**: Each tab renders `[Icon] [Tab Name] [Directory] [Split Count]`, showing the active pane&apos;s compact working directory (`~`, `~/repo`, `~/…/leaf`) to the right of the tab name with subtle opacity and a right-edge fade so the shell/app name stays primary.
- Auto-detected shell profiles are selectable in **Settings (`Alt+,`) → Shell &amp; AI**:
  - **Windows**: PowerShell 7 (`pwsh`), Windows PowerShell, Git Bash (when detected), WSL, and Command Prompt (`cmd`).
  - **Linux**: Bash, Zsh, Fish, and Nushell.

### Fresh Launch vs. Saved Workspace Restoration
- **Fresh app launch**: Opens cleanly in your home directory (`~/`) with a fresh shell ready for immediate work. If a saved custom shell binary was later uninstalled, Reonucleus falls back safely to the default system shell instead of failing to spawn.
- **Workspaces (`Ctrl+Shift+O`)**: Create, rename inline, switch, or delete persistent named workspaces stored privately in `sessions.json` (written atomically via `0o600` temp file + `sync_all()` + `rename` with symlink rejection on Unix, alongside `config.json`). Reopening or switching to a saved workspace reconstructs its tabs, nested split layout, and recovers each pane&apos;s last recorded working directory using shell-aware quoting.

---

## 3. Nested Binary-Split Tiling, Chord Modes &amp; Lock Mode

Reonucleus models every tab as a true binary split tree (rather than flattening splits into rows/columns):

- **Direct Splits &amp; Focus**: `Alt+N` splits the focused pane to the **right**; `Alt+Shift+N` splits the focused pane **down**; `Alt+H` / `Alt+L` focus the previous / next split pane; `Alt+W` closes the active pane (or floating scratchpad); `Ctrl+D` sends EOF to close the active shell (and exits the app cleanly when closing the final pane).
- **Draggable Tabs, Interactive Dividers &amp; Multi-Split Docking**: Drag any tab horizontally in the top bar to reorder smoothly without midpoint oscillation across uneven tab widths, or drag downward onto the terminal stage to dock vertically or horizontally onto any pane&apos;s Left / Right / Top / Bottom split zone. Drag any `.split-divider` handle to adjust split ratios (`15%–85%`, persisted per workspace) or double-click a divider to reset `50/50`.
- **`480ms` Hold-to-Drag Panes with Scoped Horizon Glow**: Hold left-click stationary (`< 4px`, with no active text selection) anywhere inside a main terminal pane for `480ms` to arm pane dragging—lighting up a scoped horizon ember glow around **only** the active stage or held split pane (strictly below the top bar). Drag onto another pane&apos;s center to swap positions, onto an edge to re-tile, onto the tab bar to extract into a new tab, or onto **Float** to move into the floating scratchpad. Moving `>= 4px` before `480ms` or selecting text cancels the hold timer so drag-and-hold copy selection remains 100% intact, and single-pointer equivalents are always available via the tab and pane context menus.
- **Zellij-Style Pane Chord Mode (`Ctrl+P`)**:
  - `n` / `r` — Split right
  - `d` — Split down
  - `x` — Close active pane
  - `w` / `f` — Toggle floating scratchpad
  - `h` / `l` — Move focus left / right across panes
- **Zellij-Style Tab Chord Mode (`Ctrl+Shift+T`)**:
  - `n` — New tab
  - `x` — Close current tab
  - `h` / `l` — Previous / next tab
  - `1`–`9` — Jump directly to tab index
- **Floating Scratchpad (`Alt+F`)**:
  - Toggles an on-top scratchpad shell matching your configured window/floating opacity.
  - Resize dynamically with **`Ctrl+Scroll`** or corner dragging, and pin to any of the **4 corners** (top-left, top-right, bottom-left, bottom-right). Closing and reopening resets cleanly to its default centered size and location.
- **Lock Mode (`Ctrl+G`)**:
  - Toggles **Locked** mode on or off. While **Locked**, Reonucleus suspends its own pane/tab/overlay shortcuts and forwards every keystroke straight to the active PTY—ideal when working inside nested tmux/Zellij sessions, Neovim, Emacs, or full-screen TUI tools that use `Alt` or `Ctrl` chords. Press `Ctrl+G` again at any time to unlock.

---

## 4. Instant Overlays &amp; Full-Scrollback Search

All navigation overlays render natively inside Reonucleus&apos;s fast floating UI rather than shelling out to OS-specific popups. Toggling an open overlay closed performs zero redundant IPC fetches, and directory/file walks cache results for `10s` to keep repeated lookups instantaneous:

| Shortcut | Overlay | Behavior |
| --- | --- | --- |
| `Ctrl+Shift+F` | **Scrollback Search** | Searches the full 5,000-line scrollback buffer (not just the visible viewport) with match highlights, previous/next scroll jump, case-sensitive (`Aa`) toggle, and regex (`.*`) toggle—keeping `Ctrl+F` free for shells and AI CLIs. |
| `Ctrl+R` | **Command History** | Instant fuzzy search across `~/.bash_history`, `~/.zsh_history`, and Windows PowerShell `PSReadLine` history (cleanly discarding partial leading lines at the `2 MB` tail-read boundary). |
| `Alt+Z` | **Recent Directories (`zoxide`)** | Fuzzy jump across your frecency-ranked recently visited directories. |
| `Alt+C` | **Directory Browser (`$HOME`)** | Bounded directory walk (`1.8s` deadline, `2,500`-dir cap, `10s` TTL cache) across `$HOME` with shell-aware quoted `cd`. |
| `Ctrl+T` | **Fuzzy File Picker** | Searches files under the workspace/home tree (`10s` TTL cache) and inserts the safely quoted path at the cursor. |

---

## 5. AI Command Bar (`Alt+A`) &amp; Headless Tool Setup

### AI Command Bar (`Alt+A`)
Open the command bar anytime (or send selected terminal text directly into it via **Right-Click &rarr; Enhance in AI…**):

1. **Enhance Prompt** — Rewrites rough instructions into clean, structured prompts for coding agents and AI CLIs.
2. **Suggest Cmd** — Translates natural language into an exact Linux or Windows shell command tailored to your active shell.
3. **Ask AI** — Explains errors, flags, logs, or architecture questions inline.

- **Insert (Safe Bracketed Paste)**: Strips `\x1b[201~` / `\x9b201~` escape terminators and bare `\r` newlines so inserted text lands safely in your prompt for review before you press `Enter`.
- **Run (`Suggest Cmd` only)**: Restricted exclusively to responses generated in `Suggest Cmd` mode (`responseMode === "cmd"`), even if you switch mode tabs while reviewing a recalled `Enhance Prompt` or `Ask AI` item, so prose explanations or enhanced prompts are never executed as shell commands.
- **Compact Private AI History (`Ctrl+Shift+H`)**: Toggle the **History** drawer inside the AI Command Bar to filter recent generations (`All`, `Enhance`, `Cmd`, `Ask`), recall any entry in one click, delete individual items, or **Clear** all history. Stored separately in `ai_history.json` (mutex-serialized `0o600` atomic writes off the UI thread, capped at `50` entries and `512 KB`, scrubbing PEM private key blocks, standalone and Bearer JWTs, cloud/API tokens, and `api_key`/`secret`/`password` assignments before truncation). On compact `640×400` windows, the AI bar scrolls internally so mode tabs and **Close** always stay reachable when both **History** and **Result** panels are open.

### Headless CLI Tool Setup &amp; Live TUI Monitor
On first launch—or anytime from **Settings (`Alt+,`) → About → Run Tool Setup**—Reonucleus detects and installs optional companion tools silently in the background with zero interactive desktop wizard popups:

- **Default AI Engine**: `ollama` CLI + `qwen3:1.7b` fast reasoning weights (includes system service model detection under `/usr/share/ollama` and `/var/lib/ollama`, a `12s` zero-byte `/api/pull` stall watchdog, and an IPv4-first resumable OCI GGUF download verified with FIPS 180-4 SHA-256—evicting corrupted cached blobs automatically—plus `ollama create` fallback).
- **Productivity Companions**: `starship` prompt, `zoxide` smart `cd`, `fzf` fuzzy finder (with `https://github.com/` origin and SHA-256 digest verification on GitHub archives), and optional `claude` CLI.
- **Minimizable TUI Monitor**: Streams live `% · MB/s` download telemetry, a smooth `100ms` elapsed clock, **Cancel**, and **Minimize to Background** so you can keep working in your shell while setup completes.

---

## 6. AI-CLI Interoperability (Selection, Context Menu &amp; Image Paste)

Reonucleus is tested specifically for daily workflows inside terminal coding agents (`agy`, `claude`, `codex`):

- **Smooth Differential TUI Updates &amp; Live Typography Resize Safety**: Ships a custom Unicode 15 cell-width provider (`Emoji_Presentation=Yes`, `VS16`/`VS15`, `ZWJ` clusters, skin tones, and Regional Indicator flags) plus $O(N)$ DEC Mode `2026` (`\x1b[?2026h`…`\x1b[?2026l`) synchronized frame buffering (refresh-rate-matched `~2`-frame hold `12–34ms` / `256 KiB` cap, with a 7-byte sliding tail window so markers split across PTY read chunks still buffer cleanly) and `DECRQM` support so status badges like `📎 1 image(s)` &rarr; `📎 2 image(s)` update cleanly in place without cell drift (`12`). Changing terminal font family, size, or line height while an Ink/TUI CLI is active (or in a background tab) debounces PTY `SIGWINCH`, clears the 2D canvas glyph texture atlas, re-measures cells cleanly, and preserves scrollback navigation without freezing the prompt.
- **Context-Aware AI CLI Copy Sanitization vs. Verbatim Terminal Copy**: When copying inside AI CLIs (`agy`, `claude`, `codex`, `gemini`, `aider`, `goose`, `opencode`, `qwen`, `cline`), Reonucleus automatically strips TUI chrome—outer `│`/`┃` box borders, `(ctrl+o to expand)` / `(ctrl+r to expand)` hints, full-width horizontal rules, and leading/trailing padding—while preserving fenced ```` ``` ```` code-block indentation. Copying from plain shells or editors (`vim`, `nano`) remains 100% verbatim.
- **Drag-Scroll &amp; TUI Selection Retention**: Highlight text smoothly across scrollback boundaries and retain selections even inside mouse-tracking TUIs.
- **Deadlock-Free Copy/Paste Across All Pairs**: Supports terminal&rarr;terminal, terminal&rarr;CLI, CLI&rarr;terminal, and CLI&rarr;CLI copy/paste cleanly on Wayland, X11, and Windows without clipboard stalls.
- **Ubuntu-Style Right-Click Menu**: **Copy**, **Paste**, **Enhance in AI…**, **Copy Visible Screen**, **Select All**, **Mouse Selection in CLI Apps**, **Find in Terminal…**, **Split Right** / **Split Down**, **Swap with Next Pane**, **Move Pane to New Tab**, **Move Pane to Floating**, **Clear Terminal**, **Force Reset Pane**, and **Close Pane**.
- **`Ctrl+Click` Web Link, File &amp; Directory Opener**: Hold `Ctrl` (`Cmd` on macOS) and click any `http(s)://` URL, `file://` URI, absolute/tilde path, workspace-relative path (`src/App.tsx:42`, `README.md#L10`), or directory (`scripts/`) in terminal output or OSC 8 hyperlinks. Web URLs open in your default browser, directories open in your system file manager, safe files open in their default application, and executables/scripts/shortcuts are safely **revealed in the file manager** instead of executed.
- **Native Image Paste &amp; File Drag-and-Drop**: Press `Ctrl+V`, `Ctrl+Shift+V`, or **Right-Click → Paste** with a screenshot on the clipboard (or drag an image/file onto the pane) to save a private `0o600` temp PNG (capped at 20 MB, auto-pruned after 24h) and pass its path cleanly to AI CLIs and shells.

---

## 7. Appearance, Accessibility &amp; Custom Shortcuts

Open **Settings (`Alt+,`)** (rendered as a solid, high-legibility overlay independent of terminal transparency):

- **Surfaces &amp; Opacity**: Switch between **Translucent Glass** (Warp-style soft radial ambient glow + glass floating overlays) and **Solid** mode, plus fine-grained window opacity, floating panel opacity, and corner radius sliders.
- **8 Curated Theme Presets**: `Obsidian Glass`, `Nordic Frost`, `Cyber Dusk`, `Solid Graphite`, `Daylight Paper`, `Cloudy Mist`, `One Dark`, and `Retro CRT`—all enforcing WCAG AA terminal TUI contrast (`minimumContrastRatio: 4.5`) so editors like `nano` and `vim` stay crisp even on light themes.
- **Typography**: `16px` readable UI controls paired with a **Nerd Font–compatible terminal font selector** (`JetBrainsMono`, `FiraCode`, `CaskaydiaCove`, `GeistMono`, `MesloLGS`, `Hack`) and animated underline/bar/block cursor styles.
- **Rebindable Shortcuts, Portable JSON Import/Export &amp; Screen-Reader Live Regions**: Click any binding in **Settings → Shortcuts** to assign a new key combo with live duplicate conflict warnings, or **Export** / **Import** validated `reonucleus.shortcuts` v1 JSON profiles across Linux and Windows machines (capped at `64 KB`, rejecting bare/`Shift`-only typing-lockout keys and reserved `Ctrl+Alt+Shift+Q`). Chord/Lock mode transitions, AI Command Bar states, and Shortcuts import/export feedback update pre-mounted persistent `role="status"` (`aria-live="polite"`) regions so screen readers (Orca, NVDA, VoiceOver) announce status changes reliably on first trigger.

---

## 8. In-App Self-Updater &amp; Emergency Recovery

### In-App Self-Updater (`Settings → About`)
- **Manual Check**: Click **Check for Updates** to query GitHub Releases (10-minute response cache), review available version size and release notes, and install with one click.
- **Automatic Updates**: Toggle **Automatic updates** to verify and stage new releases in the background. Active shell sessions are never forcibly killed—the updated binary takes effect automatically in new windows or immediately via **Relaunch Terminal** (which spawns the updated Reonucleus window in `$HOME` before tearing down active PTYs—never restarting the OS or desktop session).
- **Cryptographic Integrity**: Every download verifies exact size, ELF/PE headers, and a FIPS 180-4 `SHA-256` digest against the official GitHub Release before performing an atomic binary swap.

### Emergency Recovery
- **`Ctrl+Alt+Shift+Q`**: Immediate **Force Quit** terminating all shell process trees cleanly.
- **`Shift+Click` Window Close**: Force-exit bypass if a child process holds the window open.
- **Right-Click → Force Reset Pane**: Terminates the stuck pane&apos;s process group (direct guarded POSIX `killpg` `SIGHUP` on Unix, PID-guarded `taskkill /T /F` on Windows) and spawns a fresh shell in place.
