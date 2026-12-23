# AGENTS.md

## Verification & Local Install

- Verify changes with `npm run check` (`scripts/check-invariants.mjs`, `tsc --noEmit`, `scripts/test-frontend.mjs`, `cargo test --locked`, `cargo clippy --all-targets -- -D warnings`; enforced by `.githooks/pre-commit`).
- Build and atomically update `~/.local/bin/reonucleus` on Linux with `npm run install:local` (or `npm run install:local:fast` for fast thin-LTO iteration). Leave running `reonucleus` processes untouched—the active CLI session often runs inside Reonucleus.
- Keep version numbers synchronized across `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `src-tauri/tauri.conf.json`.

## Runtime & Platform Constraints

- **Off-thread IPC**: Run filesystem walks and subprocesses inside `tauri::async_runtime::spawn_blocking` through `proc_util::run_with_timeout` (`CREATE_NO_WINDOW` `0x08000000` on Windows; `-Sta` on `powershell.exe` clipboard calls).
- **Wayland Clipboard**: Return immediately from `copyTextToClipboard` once `clipboard_write_text` (`wl-copy` with `Stdio::null()` stdout/stderr) succeeds so WebKitGTK keeps `wl-paste` deadlock-free.
- **Headless Browser QA & Secret Tests**: Redirect `</dev/null` when backgrounding `npx vite` (exits on stdin EOF), dismiss the initial `.modal-backdrop` (`OnboardingModal`) with `Escape` in fresh preview sessions, and wait on `.xterm-screen` (xterm's helper textarea is `0×0`). Build unit-test JWTs/tokens dynamically at runtime—`check-invariants.mjs` scans test files too.

## References

- Code review judgement rules (`#[cfg]` symmetry, IPC event ordering, `config.json` migrations, motion): [CODING_STANDARDS.md](CODING_STANDARDS.md)
- Visual tokens, themes, typography, and surface hierarchy: [.design/DESIGN.md](.design/DESIGN.md)
- Headless CLI installer, SHA-256 self-updater & secret-redacted AI history: [src-tauri/src/installer.rs](src-tauri/src/installer.rs), [src-tauri/src/updater.rs](src-tauri/src/updater.rs), [src-tauri/src/ai_history.rs](src-tauri/src/ai_history.rs)
- Pure split-tree, session parsing, contrast, shortcut schema & Unicode 15 tables: [src/treeUtils.ts](src/treeUtils.ts), [src/shortcuts.ts](src/shortcuts.ts), [src/unicode15.ts](src/unicode15.ts), [scripts/test-frontend.mjs](scripts/test-frontend.mjs), [scripts/fixtures/shortcuts-cases.json](scripts/fixtures/shortcuts-cases.json)
- Frontend terminal, quick overlays, tab identity popover, AI command bar & DEV preview mocks: [src/components/TerminalPane.tsx](src/components/TerminalPane.tsx), [src/components/QuickOverlay.tsx](src/components/QuickOverlay.tsx), [src/components/TabIdentityPopover.tsx](src/components/TabIdentityPopover.tsx), [src/components/AiCommandBar.tsx](src/components/AiCommandBar.tsx), [src/tauriPreviewMock.ts](src/tauriPreviewMock.ts)
