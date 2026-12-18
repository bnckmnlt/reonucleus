# AGENTS.md

## Verification & Local Install

- Verify changes with `npm run check` (`scripts/check-invariants.mjs`, `tsc --noEmit`, `cargo test --locked`, `cargo clippy --all-targets -- -D warnings`; enforced by `.githooks/pre-commit`).
- Build and atomically update `~/.local/bin/reonucleus` on Linux with `npm run install:local`. Leave running `reonucleus` processes untouched—the active CLI session often runs inside Reonucleus.
- Keep version numbers synchronized across `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `src-tauri/tauri.conf.json`.

## Runtime & Platform Constraints

- **Off-thread IPC**: Run filesystem walks and subprocesses inside `tauri::async_runtime::spawn_blocking` through `proc_util::run_with_timeout` (`CREATE_NO_WINDOW` `0x08000000` on Windows; `-Sta` on `powershell.exe` clipboard calls).
- **Wayland Clipboard**: Return immediately from `copyTextToClipboard` once `clipboard_write_text` (`wl-copy` with `Stdio::null()` stdout/stderr) succeeds so WebKitGTK keeps `wl-paste` deadlock-free.

## References

- Code review judgement rules (`#[cfg]` symmetry, IPC event ordering, `config.json` migrations, motion): [CODING_STANDARDS.md](CODING_STANDARDS.md)
- Visual tokens, themes, typography, and surface hierarchy: [.design/DESIGN.md](.design/DESIGN.md)
- Headless CLI installer & IPv4 OCI downloader: [src-tauri/src/installer.rs](src-tauri/src/installer.rs)
- SHA-256 self-updater (GitHub Releases): [src-tauri/src/updater.rs](src-tauri/src/updater.rs)
- Pure split-tree, session parsing, contrast & TUI formatters: [src/treeUtils.ts](src/treeUtils.ts)
- Frontend terminal, quick overlays, and AI command bar: [src/components/TerminalPane.tsx](src/components/TerminalPane.tsx), [src/components/QuickOverlay.tsx](src/components/QuickOverlay.tsx), [src/components/AiCommandBar.tsx](src/components/AiCommandBar.tsx)
