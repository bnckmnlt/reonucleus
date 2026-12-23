#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod ai_history;
mod config;
mod history;
mod installer;
mod proc_util;
mod pty;
mod tools;
mod updater;

use pty::PtyManager;

fn print_help() {
    println!(
        "Reonucleus\n\n\
         USAGE:\n\
         \treonucleus [OPTIONS]\n\n\
         OPTIONS:\n\
         \t--set-default       Bind GNOME Ctrl+Alt+T shortcut to this Reonucleus binary\n\
         \t--restore-default   Restore the default GNOME terminal shortcut\n\
         \t--help, -h          Show this help message"
    );
}

#[cfg(unix)]
fn run_gsettings(args: &[&str]) -> Result<String, String> {
    let out = std::process::Command::new("gsettings")
        .args(args)
        .output()
        .map_err(|e| format!("Failed to run gsettings: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!("gsettings failed: {stderr}"));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[cfg(unix)]
fn parse_gsettings_list(raw: &str) -> Vec<String> {
    let inner = raw.trim().trim_start_matches("@as ").trim();
    let inner = inner.trim_start_matches('[').trim_end_matches(']');
    inner
        .split(',')
        .map(|s| s.trim().trim_matches('\'').trim_matches('"').to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

#[cfg(unix)]
fn format_gsettings_list(items: &[String]) -> String {
    if items.is_empty() {
        "[]".to_string()
    } else {
        let joined = items
            .iter()
            .map(|s| format!("'{s}'"))
            .collect::<Vec<_>>()
            .join(", ");
        format!("[{joined}]")
    }
}

#[cfg(unix)]
fn set_gnome_default() -> Result<(), String> {
    const MEDIA_SCHEMA: &str = "org.gnome.settings-daemon.plugins.media-keys";
    const CUSTOM_PATH: &str =
        "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/warp-term/";
    let custom_schema = format!("{MEDIA_SCHEMA}.custom-keybinding:{CUSTOM_PATH}");

    let exe = std::env::current_exe()
        .map_err(|e| format!("Failed to resolve current executable: {e}"))?;
    let exe_str = exe
        .to_str()
        .ok_or_else(|| "Executable path is not valid UTF-8".to_string())?;

    let existing = run_gsettings(&["get", MEDIA_SCHEMA, "custom-keybindings"])?;
    let mut list = parse_gsettings_list(&existing);
    if !list.iter().any(|p| p == CUSTOM_PATH) {
        list.push(CUSTOM_PATH.to_string());
    }
    let list_val = format_gsettings_list(&list);

    run_gsettings(&["set", MEDIA_SCHEMA, "terminal", "[]"])?;
    run_gsettings(&["set", MEDIA_SCHEMA, "custom-keybindings", &list_val])?;
    run_gsettings(&["set", &custom_schema, "name", "Reonucleus"])?;
    run_gsettings(&["set", &custom_schema, "command", exe_str])?;
    run_gsettings(&["set", &custom_schema, "binding", "<Control><Alt>t"])?;
    Ok(())
}

#[cfg(unix)]
fn restore_gnome_default() -> Result<(), String> {
    const MEDIA_SCHEMA: &str = "org.gnome.settings-daemon.plugins.media-keys";
    const CUSTOM_PATH: &str =
        "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/warp-term/";
    let custom_schema = format!("{MEDIA_SCHEMA}.custom-keybinding:{CUSTOM_PATH}");

    let existing = run_gsettings(&["get", MEDIA_SCHEMA, "custom-keybindings"])?;
    let list: Vec<String> = parse_gsettings_list(&existing)
        .into_iter()
        .filter(|p| p != CUSTOM_PATH)
        .collect();
    let list_val = format_gsettings_list(&list);

    run_gsettings(&["set", MEDIA_SCHEMA, "custom-keybindings", &list_val])?;
    let _ = run_gsettings(&["reset-recursively", &custom_schema]);
    run_gsettings(&["reset", MEDIA_SCHEMA, "terminal"])?;
    Ok(())
}

#[cfg(not(unix))]
fn set_gnome_default() -> Result<(), String> {
    Err("--set-default is only supported on GNOME/Linux.".to_string())
}

#[cfg(not(unix))]
fn restore_gnome_default() -> Result<(), String> {
    Err("--restore-default is only supported on GNOME/Linux.".to_string())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    for arg in &args {
        match arg.as_str() {
            "--help" | "-h" => {
                print_help();
                return;
            }
            "--set-default" => {
                if let Err(err) = set_gnome_default() {
                    eprintln!("Error: {err}");
                    std::process::exit(1);
                }
                println!("Bound GNOME Ctrl+Alt+T to Reonucleus.");
                return;
            }
            "--restore-default" => {
                if let Err(err) = restore_gnome_default() {
                    eprintln!("Error: {err}");
                    std::process::exit(1);
                }
                println!("Restored default GNOME terminal shortcut.");
                return;
            }
            _ => {}
        }
    }

    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    updater::init_startup_exe();
    std::thread::spawn(tools::cleanup_stale_clipboard_images);

    tauri::Builder::default()
        .manage(PtyManager::default())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                use tauri::Manager;
                window.app_handle().state::<PtyManager>().kill_all();
            }
        })
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_copy_text,
            pty::pty_paste,
            pty::pty_jump_dir,
            pty::pty_restart,
            pty::pty_resize,
            pty::pty_kill,
            pty::pty_get_cwds,
            pty::pty_get_pane_meta,
            pty::set_display_refresh_rate,
            pty::get_home_dir,
            pty::force_quit_app,
            ai::ai_query,
            history::load_history,
            history::load_zoxide_dirs,
            history::list_files,
            history::list_dirs,
            config::load_config,
            config::save_config,
            config::load_sessions,
            config::save_sessions,
            config::export_shortcuts_file,
            ai_history::load_ai_history,
            ai_history::append_ai_history,
            ai_history::delete_ai_history_entry,
            tools::check_tools,
            tools::list_shells,
            installer::install_tools,
            installer::get_tool_install_state,
            installer::cancel_tool_install,
            updater::get_app_update_state,
            updater::check_app_update,
            updater::install_app_update,
            updater::relaunch_app,
            tools::save_clipboard_image,
            tools::clipboard_write_text,
            tools::clipboard_read_text,
            tools::open_terminal_link,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                use tauri::Manager;
                app_handle.state::<PtyManager>().kill_all();
            }
        });
}
