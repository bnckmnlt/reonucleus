# AGENTS.md

## Verification & Local Install

- Verify changes with `npm run check` (runs `scripts/check-invariants.mjs`, `tsc --noEmit`, `cargo test`, and `cargo clippy --all-targets -- -D warnings`; enforced automatically by `.githooks/pre-commit`).
- Build and atomically update `~/.local/bin/reonucleus` on Linux with `npm run install:local`.
- Keep version numbers identical across `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`.

## Runtime & Platform Constraints

- **Off-thread IPC**: Run filesystem walks and subprocesses inside `tauri::async_runtime::spawn_blocking` through `proc_util::run_with_timeout` (`CREATE_NO_WINDOW` `0x08000000` on Windows; pass `-Sta` to `powershell.exe` when accessing `System.Windows.Forms.Clipboard`).
- **Wayland Clipboard**: Return immediately from `copyTextToClipboard` once `clipboard_write_text` (`wl-copy` with `Stdio::null()` stdout/stderr) succeeds so WebKitGTK keeps `wl-paste` deadlock-free.
- **WebKitGTK Surfaces**: Keep opaque `rgb(...)` modals free of `backdrop-filter` (`WEBKIT_DISABLE_DMABUF_RENDERER=1` falls back to CPU blur during scroll).

## References

- Code review judgement rules (`#[cfg]` symmetry, IPC event ordering, `config.json` migrations, motion): [CODING_STANDARDS.md](CODING_STANDARDS.md)
- Visual tokens, themes, typography, and surface hierarchy: [.design/DESIGN.md](.design/DESIGN.md)
