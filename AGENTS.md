# AGENTS.md

## Build & Check Invariants

- Run `npm run check` (`tsc --noEmit`, `cargo test`, `cargo clippy --all-targets -- -D warnings`) before committing.
- Always `touch src-tauri/build.rs` after `npm run build` and before `cargo build --release` so `tauri::generate_context!()` re-embeds updated `dist/` assets.
- Install local Linux builds atomically to avoid `ETXTBSY`: `cp src-tauri/target/release/warp-term ~/.local/bin/reonucleus.new && mv ~/.local/bin/reonucleus.new ~/.local/bin/reonucleus`.
- Bump version in three places on release: `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` (`SettingsModal.tsx` reads `__APP_VERSION__` from `package.json`).

## Platform & Performance Constraints

- **Async IPC & Subprocesses**: Run every filesystem walk and subprocess inside `tauri::async_runtime::spawn_blocking` via `proc_util::run_with_timeout` (never on Tauri's main GUI loop).
- **Wayland Clipboard**: `copyTextToClipboard` returns immediately once `clipboard_write_text` (`wl-copy`) succeeds; calling `navigator.clipboard.writeText` afterward makes WebKitGTK take clipboard ownership and deadlocks `wl-paste`. Both `stdout` and `stderr` on `wl-copy`/`xclip` writes use `Stdio::null()`.
- **Wayland / WebKitGTK Rendering**: Keep `"visible"` unset (default `true`) in `src-tauri/tauri.conf.json` (hidden windows stall `requestAnimationFrame` on Wayland). Omit `backdrop-filter` on opaque `rgb(...)` modals (`WEBKIT_DISABLE_DMABUF_RENDERER=1` runs software blur on scroll).
- **Windows Subprocesses**: `proc_util` sets `CREATE_NO_WINDOW` (`0x08000000`) on all `#[cfg(windows)]` spawns; PowerShell `System.Windows.Forms.Clipboard` calls require `-Sta`.

## References

- Design tokens, themes, and surface rules: [.design/DESIGN.md](.design/DESIGN.md)
