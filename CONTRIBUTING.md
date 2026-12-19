# Contributing to Reonucleus

Thank you for helping improve **Reonucleus**.

## Local Development Setup

### Prerequisites

- **Node.js 22 LTS** (Node.js 20+ supported)
- **Rust stable toolchain** with `clippy` (`rustup component add clippy`)
- **Linux (Ubuntu/Debian)**:
  ```bash
  sudo apt update && sudo apt install -y libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev
  ```
- **Windows (10/11)**: MSVC Build Tools (`Desktop development with C++`) and built-in Microsoft Edge WebView2.

### Clone, Install &amp; Enable Pre-Commit Hook

```bash
git clone https://github.com/bnckmnlt/reonucleus.git
cd reonucleus
npm ci
git config core.hooksPath .githooks # also configured automatically by `npm run check`
```

- **Frontend dev preview** (`http://localhost:1420`):
  ```bash
  npm run dev
  ```
- **Build &amp; atomically install locally on Linux** (`~/.local/bin/reonucleus`):
  ```bash
  npm run install:local       # Production fat-LTO binary
  npm run install:local:fast  # Fast thin-LTO binary for local iteration
  ```

> **Live-terminal note**: Never kill running `reonucleus` processes while testing locally—an active developer CLI session often runs inside Reonucleus. `npm run install:local` stages the new binary to `.new` and replaces `~/.local/bin/reonucleus` atomically with `mv`.

---

## Repository Safety &amp; Privacy Hygiene Rules

- **Never commit personal paths, email addresses, `.env` files, or API tokens.** [`scripts/check-invariants.mjs`](./scripts/check-invariants.mjs) scans all non-ignored repository files on pre-commit and CI, rejecting personal home or local mount paths, personal email addresses, private keys, and token prefixes automatically. Use generic placeholders (`~/.local/bin/reonucleus`, `/home/user/...`, `C:\Users\dev\...`) in docs and tests.
- **Keep release versions and lockfiles synchronized.** `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and `src-tauri/Cargo.lock` must stay in sync (`CI` runs `cargo test --locked` on both Linux and Windows), and [`CHANGELOG.md`](./CHANGELOG.md) must include a matching `## [x.y.z]` section before tagging `vx.y.z`.
- **Keep scratch files out of Git.** Only intentional public documentation (`README.md`, `docs/PRODUCT.md`, `docs/BRAND_GUIDELINES.md`, `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `LICENSE`) and project source files belong in commits.

---

## Engineering &amp; Cross-Platform UX Standards

Review [`CODING_STANDARDS.md`](./CODING_STANDARDS.md) and [`.design/DESIGN.md`](./.design/DESIGN.md) before modifying native or UI modules:

- **Cross-Platform `#[cfg]` Symmetry (`src-tauri/src/`)**: Gate every OS-specific helper, constant, and import with `#[cfg(unix)]`, `#[cfg(windows)]`, or `#[cfg(any(unix, test))]` so both `--bin` and `--tests` compile with zero warnings under `cargo clippy --all-targets -- -D warnings` on Linux and Windows.
- **Windows PowerShell 5.1 Safety**: Pass paths and URLs into `powershell.exe` through environment variables (`cmd.env(...)`) and join commands with semicolons—never use `&&` inside `powershell.exe` invocations (enforced automatically by `scripts/check-invariants.mjs`).
- **Off-Thread IPC &amp; Stream Ordering**: Run filesystem walks and external processes inside `tauri::async_runtime::spawn_blocking` via `proc_util::run_with_timeout`, and guard `invoke(...).then(...)` callbacks against overwriting newer `app.emit(...)` progress events.
- **Persisted Config Default Migrations**: When updating a default in `AppConfig::default()` / `DEFAULT_CONFIG`, migrate untouched legacy defaults in `load_config()` without overwriting intentional user overrides.
- **Compositor-Only Motion &amp; Glass Scoping (`src/styles.css`)**: Transition explicit properties (`transform`, `opacity`)—never `transition: all`. Keep `backdrop-filter` scoped strictly under `:root[data-surface="glass"]` and never apply it to `.app-shell` (prevents WebKitGTK full-window CPU blur). Keep `visible` omitted/true in `src-tauri/tauri.conf.json` so Wayland never stalls startup frames.

---

## Pre-PR Verification Checklist

Run the full guardrail, build, and locked Rust test suite locally before committing or opening a pull request:

```bash
npm run check
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

`npm run check` configures `.githooks` idempotently and runs `scripts/check-invariants.mjs` (version/tag parity, Wayland visibility, CSS motion &amp; glass scoping, PowerShell 5.1 safety, dead helper checks, repo/test JWT &amp; credential leak scanning, external `kill`/`pkill`/`killall` bans, and async off-thread IPC command checks), `tsc --noEmit`, `node scripts/test-frontend.mjs`, `cargo test --locked`, and `cargo clippy --all-targets -- -D warnings`.
