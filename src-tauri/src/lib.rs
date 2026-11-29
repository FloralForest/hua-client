mod ssh;
mod sftp;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use tauri::Manager;

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(ssh::Sessions::default())
        .manage(sftp::TransferGate::default())
        .invoke_handler(tauri::generate_handler![
            ssh::ssh_connect,
            ssh::ssh_write,
            ssh::ssh_resize,
            ssh::ssh_disconnect,
            sftp::sftp_list,
            sftp::sftp_upload,
            sftp::sftp_download,
        ])
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                ssh::close_all(&window.state::<ssh::Sessions>());
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
