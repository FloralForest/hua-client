use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use std::{
    ffi::OsString,
    io::{Read, Write},
    sync::{Arc, Mutex, mpsc},
    thread,
};
use tauri::{State, async_runtime::spawn_blocking, ipc::Channel};

type Input = Arc<Mutex<Box<dyn Write + Send>>>;
type Reply<T = ()> = Result<T, String>;

pub(crate) struct Session {
    id: String,
    master: Box<dyn MasterPty + Send>,
    input: Input,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

pub(crate) type Sessions = Arc<Mutex<Option<Session>>>;

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum StreamEvent {
    Output { bytes: Vec<u8> },
    Closed { code: Option<u32> },
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.clamp(2, 400), rows: rows.clamp(2, 200), pixel_width: 0, pixel_height: 0 }
}

pub(crate) fn valid_host(host: &str) -> bool {
    host.len() <= 253
        && (host.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric) || host.starts_with("::"))
        && host.bytes().all(|b| b.is_ascii_alphanumeric() || b".:%_-".contains(&b))
}

pub(crate) fn valid_username(username: &str) -> bool {
    username.len() <= 128
        && username.as_bytes().first().is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_')
        && username.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.@\\-".contains(&b))
}

pub(crate) fn ssh_binary() -> OsString {
    #[cfg(windows)]
    {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| OsString::from(r"C:\Windows"));
        std::path::PathBuf::from(root).join(r"System32\OpenSSH\ssh.exe").into_os_string()
    }
    #[cfg(not(windows))]
    {
        OsString::from("ssh")
    }
}

#[tauri::command]
pub(crate) async fn ssh_connect(
    sessions: State<'_, Sessions>,
    id: String,
    host: String,
    username: String,
    port: u16,
    cols: u16,
    rows: u16,
    on_event: Channel<StreamEvent>,
) -> Reply {
    if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        || !valid_host(&host) || !valid_username(&username) || port == 0
    {
        return Err("SSH 主机、用户名或端口无效。".into());
    }
    let sessions = sessions.inner().clone();
    spawn_blocking(move || {
        let mut slot = sessions.lock().map_err(|_| "终端状态不可用。")?;
        if slot.is_some() {
            return Err("已有 SSH 终端，请先断开。".into());
        }
        let pair = native_pty_system().openpty(size(cols, rows))
            .map_err(|_| "无法初始化系统伪终端。")?;
        let mut reader = pair.master.try_clone_reader().map_err(|_| "无法读取终端。")?;
        let input = pair.master.take_writer().map_err(|_| "无法写入终端。")?;
        let mut command = CommandBuilder::new(ssh_binary());
        // 不经过本地 shell，不拼接命令；主机和端口只能作为 OpenSSH 参数。
        command.args(["-tt", "-o", "ConnectTimeout=12", "-p"]);
        command.arg(port.to_string());
        command.args(["-l", &username, "--", &host]);
        command.env("TERM", "xterm-256color");
        let mut child = pair.slave.spawn_command(command)
            .map_err(|_| "无法启动 OpenSSH。请确认系统已安装 OpenSSH 客户端。")?;
        let mut output_killer = child.clone_killer();
        drop(pair.slave);
        *slot = Some(Session {
            id: id.clone(),
            master: pair.master,
            input: Arc::new(Mutex::new(input)),
            killer: child.clone_killer(),
        });
        drop(slot);

        let (finished, outcome) = mpsc::channel();
        // 读取与回收分开；Windows ConPTY 关闭时仍要让读线程排空输出。
        thread::spawn(move || {
            let code = child.wait().ok().map(|status| status.exit_code());
            let active = sessions.lock().ok().and_then(|mut slot| {
                if slot.as_ref().is_some_and(|entry| entry.id == id) { slot.take() } else { None }
            });
            drop(active);
            let _ = finished.send(code);
        });
        thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if on_event.send(StreamEvent::Output { bytes: buf[..n].to_vec() }).is_err() {
                            let _ = output_killer.kill();
                            break;
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => {
                        let _ = output_killer.kill();
                        break;
                    }
                }
            }
            drop(reader);
            let _ = on_event.send(StreamEvent::Closed { code: outcome.recv().ok().flatten() });
        });
        Ok(())
    }).await.map_err(|_| "启动 SSH 任务失败。")?
}

#[tauri::command]
pub(crate) async fn ssh_write(sessions: State<'_, Sessions>, id: String, data: String) -> Reply {
    if data.len() > 1024 * 1024 {
        return Err("单次终端输入过长。".into());
    }
    let input = {
        let slot = sessions.lock().map_err(|_| "终端状态不可用。")?;
        slot.as_ref().filter(|entry| entry.id == id).map(|entry| entry.input.clone())
            .ok_or("SSH 会话已关闭。")?
    };
    spawn_blocking(move || {
        input.lock().map_err(|_| "终端输入不可用。")?
            .write_all(data.as_bytes()).map_err(|_| "终端输入发送失败。".into())
    }).await.map_err(|_| "终端输入任务失败。")?
}

#[tauri::command]
pub(crate) fn ssh_resize(sessions: State<'_, Sessions>, id: String, cols: u16, rows: u16) -> Reply {
    let slot = sessions.lock().map_err(|_| "终端状态不可用。")?;
    if let Some(entry) = slot.as_ref().filter(|entry| entry.id == id) {
        entry.master.resize(size(cols, rows)).map_err(|_| "调整终端大小失败。")?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn ssh_disconnect(sessions: State<'_, Sessions>, id: String) -> Reply {
    let mut slot = sessions.lock().map_err(|_| "终端状态不可用。")?;
    if let Some(entry) = slot.as_mut().filter(|entry| entry.id == id) {
        entry.killer.kill().map_err(|_| "停止 SSH 进程失败。")?;
    }
    Ok(())
}

pub(crate) fn close_all(sessions: &Sessions) {
    if let Ok(mut slot) = sessions.lock() {
        if let Some(active) = slot.as_mut() {
            let _ = active.killer.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_and_username_reject_command_options_and_whitespace() {
        for host in ["127.0.0.1", "ssh.example.test", "2001:db8::1", "::1"] {
            assert!(valid_host(host));
        }
        for host in ["", "-oProxyCommand=local", "host name", "user@host", "host\nnext"] {
            assert!(!valid_host(host));
        }
        assert!(valid_username("dev-user"));
        assert!(!valid_username("-root"));
        assert!(!valid_username("dev user"));
    }
}
