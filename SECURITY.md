# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.3.x` | Yes |
| `< 0.3.0` | No (upgrade to `0.3.5+`) |

## Reporting a Vulnerability

Please **do not** open public GitHub issues for suspected security vulnerabilities. Report security findings privately via [GitHub Security Advisories](https://github.com/bnckmnlt/reonucleus/security/advisories/new) with:

1. Affected boundary (React / `@xterm/xterm` UI, Tauri v2 IPC, PTY / shell spawning, clipboard bridge, headless CLI tool installer, or SHA-256 self-updater).
2. Minimal steps to reproduce or proof-of-concept payload.
3. Expected vs. actual security impact.

---

## Security &amp; Local Isolation Architecture

Reonucleus runs locally as a native Rust + Tauri v2 desktop terminal and enforces defense-in-depth across its WebView, IPC, PTY, filesystem, and update boundaries:

### 1. Strict Tauri v2 CSP &amp; Least-Privilege Capabilities
- **Locked Content Security Policy**: [`src-tauri/tauri.conf.json`](./src-tauri/tauri.conf.json) enforces `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ipc: http://ipc.localhost`, blocking remote scripts, external fetches, and inline script execution inside the WebView.
- **Minimal Window Capabilities**: [`src-tauri/capabilities/default.json`](./src-tauri/capabilities/default.json) grants only `core:default` and frameless window chrome permissions (`allow-start-dragging`, `allow-minimize`, `allow-toggle-maximize`, `allow-close`, `allow-show`) with zero arbitrary WebView shell-execution plugin enabled.

### 2. Terminal Input, Bracketed-Paste &amp; Command Hardening
- **Bracketed-Paste Sanitization &amp; PTY Input Bounds**: Non-executed pastes and AI **Insert** actions strip `\x1b[200~` / `\x1b[201~` / `\x9b200~` / `\x9b201~` escape terminators, NUL bytes, and bare `\r` newlines to prevent paste-jacking breakouts from executing unintended commands. `pty_write` enforces a `1 MiB` per-call payload cap, and `pty_spawn` validates printable-ASCII session IDs (`<= 128` bytes) and caps active sessions at `64`.
- **Guarded AI Execution**: The AI Command Bar&apos;s **Run** button is strictly gated on the originating response mode (`responseMode === "cmd"`), preventing **Enhance Prompt** and **Ask AI** outputs (including recalled AI history entries after switching tabs) from ever being executed as shell commands.
- **Validated Shortcut Profile Import &amp; Export**: Shortcut JSON imports (`reonucleus.shortcuts` v1) are capped at `64 KB`, parsed with `Object.hasOwn` prototype-pollution defenses across 15 allowlisted action IDs, reject bare or `Shift`-only character bindings that would lock out normal typing as well as reserved `Ctrl+Alt+Shift+Q` (**Force Quit**), and write exports atomically via `0o600` temp files with symlink rejection.
- **Guarded `Ctrl+Click` Link &amp; Path Opener (`open_terminal_link`) &amp; Bounded Runtime Metadata**:
  - `open_terminal_link` enforces a `4 KB` target cap and rejects C0/DEL control characters, non-`http(s)`/`file` URI schemes (`javascript:`, `ms-msdt:`, remote `file://host/`), UNC network paths (`\\server\share`, `//server/share`, `~//server/share`), and drive-relative paths (`C:foo`).
  - Web URLs and local targets launch without `cmd.exe` shell-metacharacter parsing (Win32 `ShellExecuteW` `"open"` on Windows; `xdg-open` / `gio open` with asynchronous child reaping on Linux). Executables, scripts, installers, shortcuts, disk images, and Unix `0o111` binaries outside safe source/text/media extensions (verified across both symlink and `canonicalize()` target extensions) are **revealed in the file manager** (`explorer.exe /select,` or parent directory) rather than executed.
  - `pty_get_pane_meta` deduplicates and caps queries at `64` pane IDs with bounded `8 KB` `/proc/<pid>/cmdline` reads off the UI thread, while `parseSavedSessions` allowlists persisted `TabIconId` values and clamps split `ratio` values to `[0.15, 0.85]`.
- **Shell, Config, Model &amp; Directory Validation**:
  - `pty_spawn` only accepts shells present in the system allowlist returned by `list_shells()`, falling back safely to `default_shell()` if a previously saved custom shell binary is uninstalled.
  - `AppConfig::sanitized()` allowlists `surface_style`, `cursor_style`, `ai_backend`, and `#RRGGBB` `accent_override` on load and save.
  - `ollama_model` rejects leading `-` flag injection and unsafe characters before invoking the local CLI.
  - Directory jumps (`Alt+Z`, `Alt+C`, session working-directory restore) apply shell-aware quoting across POSIX (`sh`/`bash`/`zsh`/`fish`), PowerShell, `cmd.exe`, and Nushell.

### 3. Owner-Only Local Files, Private Caches &amp; Clipboard Isolation
- **Atomic Private Config, Session &amp; Secret-Redacted AI History State**: `config.json`, `sessions.json` (read-capped at 2 MB), and `ai_history.json` (capped at `50` entries and `512 KB` total, `2,000`-char prompt / `6,000`-char response / `64`-char ID / `32`-char backend) serialize read-modify-write cycles behind dedicated in-process mutexes off the UI thread, enforce `symlink_metadata` rejection on both read and write, and persist atomically via `create_new(true)` `0o600` temp files + `sync_all()` + `fs::rename`. Before truncation or disk persistence, `ai_history.json` scrubs PEM private key blocks (including unclosed blocks), standalone and Bearer JWTs, common cloud/API tokens, and `api_key`/`secret`/`password` assignments.
- **Scoped Temp Image Pastes**: Clipboard image pastes are capped at 20 MB, written atomically with `create_new(true)` and `0o600` permissions on Unix, and automatically pruned after 24 hours.
- **Verified Private Download Cache &amp; Tool Archives**: Resumable direct-OCI Ollama model blobs live under the user&apos;s private cache directory (`reonucleus/ollama-cache`, created with `0o700` on Unix and symlink checks) rather than shared `/tmp`, and are cryptographically verified with FIPS 180-4 `SHA-256` (automatically evicting corrupted blobs on mismatch). GitHub tool archives (`starship`, `zoxide`, `fzf`) enforce the `https://github.com/` origin prefix, refuse symlink overwrites in `~/.local/bin/`, and verify SHA-256 digests when published in the GitHub release asset metadata.
- **Deadlock-Free Clipboard Bridge**: Wayland `wl-copy` runs with `Stdio::null()` stdout/stderr and returns immediately so WebKitGTK never blocks waiting on self-owned clipboard pipes.

### 4. Bounded Off-Thread Subprocesses, Process-Tree Reaping &amp; Emergency Recovery
- **Off-Thread Timeouts &amp; Caps**: Clipboard, directory/file walking (`1.8s` deadline, `2,500`-directory cap), history indexing, and AI subprocesses execute inside `tauri::async_runtime::spawn_blocking` via `proc_util::run_with_timeout` (`2.5s` clipboard/zoxide, `45s` AI) with capped pipe draining.
- **Safe Windows Subprocess Handling**: Windows helpers set `CREATE_NO_WINDOW` (`0x08000000`), pass dynamic paths/URLs through environment variables (`cmd.env(...)`) rather than interpolated shell strings, and use PowerShell 5.1-safe semicolon syntax without `&&`.
- **Clean Process-Tree Termination &amp; Recovery**: Closing panes terminates the full shell process tree using direct POSIX `killpg(pgid, SIGHUP)` strictly guarded against `<= 1`, self-PGID, and self-PID on Unix (external `/usr/bin/kill`, `pkill`, and `killall` binaries are banned) and PID-guarded `taskkill /T /F` (`pid > 4` and `!= self_pid`) on Windows, reaping child handles cleanly. Users always retain instant recovery via `Ctrl+Alt+Shift+Q` (**Force Quit**), `Shift+Click` window close, and right-click **Force Reset Pane**.

### 5. Cryptographically Verified Self-Updates &amp; Repository Guardrails
- **FIPS 180-4 SHA-256 Self-Updater**: [`src-tauri/src/updater.rs`](./src-tauri/src/updater.rs) downloads releases exclusively from `https://github.com/bnckmnlt/reonucleus/releases/download/`, verifies exact byte length, native binary magic headers (`\x7fELF` on Linux, `MZ` on Windows), and a pure-Rust streaming `SHA-256` digest against GitHub&apos;s release asset metadata before atomically swapping the binary (with Windows `.old` rollback and startup cleanup).
- **Automated Repo &amp; CI Security Gates**: [`.githooks/pre-commit`](./.githooks/pre-commit), [`scripts/check-invariants.mjs`](./scripts/check-invariants.mjs), [`scripts/test-frontend.mjs`](./scripts/test-frontend.mjs), and [`.github/workflows/release.yml`](./.github/workflows/release.yml) block personal filesystem paths, email addresses, private keys, JWTs, vendor secret tokens, hardcoded credential-assignment literals, unscoped CSS `backdrop-filter` rules, synchronous I/O `#[tauri::command]` handlers, and external `kill`/`pkill`/`killall` subprocess calls across repository files (including tests) while enforcing manifest/tag parity, `tsc --noEmit`, frontend unit tests, `cargo test --locked`, and `cargo clippy --all-targets -- -D warnings` on both Linux and Windows.
