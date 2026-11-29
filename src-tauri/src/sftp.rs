use crate::ssh::{ssh_binary, valid_host, valid_username};
use futures_util::StreamExt;
use openssh_sftp_client::{Sftp, SftpOptions, file::TokioCompatFile};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tauri::{AppHandle, State, async_runtime::spawn_blocking};
use tauri_plugin_dialog::DialogExt;
use tokio::{
    fs::File,
    io::{self, AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::Mutex,
    time::timeout,
};

type Reply<T> = Result<T, String>;
pub(crate) type TransferGate = Mutex<()>;
const LIST_LIMIT: usize = 1000;
const TRANSFER_LIMIT: Duration = Duration::from_secs(600);

#[derive(Deserialize)]
pub(crate) struct Target {
    host: String,
    username: String,
    port: u16,
}

impl Target {
    fn validate(&self) -> Reply<()> {
        if valid_host(&self.host) && valid_username(&self.username) && self.port != 0 {
            Ok(())
        } else {
            Err("SSH 主机、用户名或端口无效。".into())
        }
    }
}

#[derive(Serialize)]
pub(crate) struct Directory {
    path: String,
    parent: Option<String>,
    entries: Vec<Entry>,
    truncated: bool,
}

#[derive(Serialize)]
struct Entry {
    name: String,
    kind: &'static str,
    size: Option<u64>,
}

#[derive(Serialize)]
pub(crate) struct Transfer {
    name: String,
    bytes: u64,
}

struct Connection {
    client: Sftp,
    _child: Child,
}

impl Connection {
    async fn open(target: Target) -> Reply<Self> {
        target.validate()?;
        let mut command = Command::new(ssh_binary());
        // Use the SFTP subsystem directly, not a shell or a parsed ssh/sftp prompt.
        command
            .args([
                "-T",
                "-o",
                "BatchMode=yes",
                "-o",
                "StrictHostKeyChecking=yes",
                "-o",
                "ConnectTimeout=12",
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=2",
                "-o",
                "ClearAllForwardings=yes",
                "-o",
                "ForwardAgent=no",
                "-o",
                "PermitLocalCommand=no",
                "-p",
            ])
            .arg(target.port.to_string())
            .args(["-l", &target.username, "-s", "--", &target.host, "sftp"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        let mut child = command.spawn().map_err(|_| "无法启动 OpenSSH 客户端。")?;
        let stdin = child.stdin.take().ok_or("无法打开 SFTP 输入通道。")?;
        let stdout = child.stdout.take().ok_or("无法打开 SFTP 输出通道。")?;
        let client = timeout(Duration::from_secs(18), Sftp::new(stdin, stdout, SftpOptions::default()))
            .await.map_err(|_| "等待 SFTP 连接超时。")?
            .map_err(|_| "无法建立 SFTP 连接。请确认主机已验证、密钥或 SSH Agent 可用，且服务器启用了 SFTP。")?;
        Ok(Self {
            client,
            _child: child,
        })
    }
}

fn valid_path(path: &str) -> bool {
    path.len() <= 4096
        && (path == "." || path.starts_with('/'))
        && !path.contains('\\')
        && !path.chars().any(char::is_control)
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && name.len() <= 255
        && !name.contains(['/', '\\'])
        && !name.chars().any(char::is_control)
}

fn child_path(dir: &str, name: &str) -> String {
    // Remote paths always use '/', even when the desktop host is Windows.
    format!("{}/{}", dir.trim_end_matches('/'), name)
}

fn parent_path(path: &str) -> Option<String> {
    let (parent, _) = path.trim_end_matches('/').rsplit_once('/')?;
    Some(if parent.is_empty() { "/" } else { parent }.to_owned())
}

fn suggest_local_name(name: &str) -> &str {
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    if reserved || name.ends_with(['.', ' ']) || name.contains([':', '*', '?', '"', '<', '>', '|'])
    {
        "download"
    } else {
        name
    }
}

async fn choose_file(app: AppHandle, save_name: Option<String>) -> Reply<Option<PathBuf>> {
    spawn_blocking(move || {
        let dialog = app.dialog().file();
        let selected = match save_name {
            Some(name) => dialog.set_file_name(name).blocking_save_file(),
            None => dialog.blocking_pick_file(),
        };
        selected
            .map(|path| path.into_path().map_err(|_| "文件路径无效。".into()))
            .transpose()
    })
    .await
    .map_err(|_| "无法打开文件选择窗口。")?
}

#[tauri::command]
pub(crate) async fn sftp_list(target: Target, path: String) -> Reply<Directory> {
    if !valid_path(&path) {
        return Err("远程目录路径无效。".into());
    }
    let connection = Connection::open(target).await?;
    timeout(Duration::from_secs(20), async {
        let mut fs = connection.client.fs();
        let path = fs
            .canonicalize(path)
            .await
            .map_err(|_| "无法解析远程目录。")?;
        let path = path
            .to_str()
            .filter(|path| valid_path(path))
            .ok_or("远程目录路径无法显示。")?;
        let dir = fs.open_dir(path).await.map_err(|_| "无法打开远程目录。")?;
        let stream = dir.read_dir();
        futures_util::pin_mut!(stream);
        let mut entries = Vec::new();
        let mut truncated = false;
        while let Some(item) = stream.next().await {
            let item = item.map_err(|_| "读取远程目录失败。")?;
            let Some(name) = item.filename().to_str().filter(|name| valid_name(name)) else {
                continue;
            };
            if entries.len() == LIST_LIMIT {
                truncated = true;
                break;
            }
            let kind = match item.file_type() {
                Some(kind) if kind.is_dir() => "directory",
                Some(kind) if kind.is_file() => "file",
                _ => "other",
            };
            entries.push(Entry {
                name: name.to_owned(),
                kind,
                size: item.metadata().len(),
            });
        }
        entries.sort_unstable_by(|a, b| {
            (a.kind != "directory", &a.name).cmp(&(b.kind != "directory", &b.name))
        });
        Ok(Directory {
            path: path.to_owned(),
            parent: parent_path(path),
            entries,
            truncated,
        })
    })
    .await
    .map_err(|_| "等待远程目录超时。")?
}

#[tauri::command]
pub(crate) async fn sftp_upload(
    app: AppHandle,
    gate: State<'_, TransferGate>,
    target: Target,
    path: String,
) -> Reply<Option<Transfer>> {
    target.validate()?;
    if !valid_path(&path) {
        return Err("远程目录路径无效。".into());
    }
    let _guard = gate.try_lock().map_err(|_| "已有传输任务。")?;
    let Some(source) = choose_file(app, None).await? else {
        return Ok(None);
    };
    let name = source
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| valid_name(name))
        .ok_or("本地文件名不受支持。")?
        .to_owned();
    if !tokio::fs::metadata(&source)
        .await
        .is_ok_and(|meta| meta.is_file())
    {
        return Err("请选择普通文件。".into());
    }
    let mut input = File::open(source).await.map_err(|_| "无法读取本地文件。")?;
    let connection = Connection::open(target).await?;
    let remote = child_path(&path, &name);
    // Exclusive creation avoids overwriting existing files (including symlinks).
    let mut output = timeout(
        Duration::from_secs(20),
        connection
            .client
            .options()
            .write(true)
            .create_new(true)
            .open(&remote),
    )
    .await
    .map_err(|_| "创建远程文件超时。")?
    .map_err(|_| "无法创建远程文件。请检查权限或是否有同名文件。")?;
    let bytes = timeout(TRANSFER_LIMIT, async {
        let mut chunk = vec![0; 64 * 1024];
        let mut bytes = 0;
        loop {
            let read = input
                .read(&mut chunk)
                .await
                .map_err(|_| "读取本地文件失败，远程文件可能不完整。")?;
            if read == 0 {
                break;
            }
            output
                .write_all(&chunk[..read])
                .await
                .map_err(|_| "写入失败，远程文件可能不完整。")?;
            bytes += read as u64;
        }
        output
            .close()
            .await
            .map_err(|_| "关闭远程文件失败，请检查远程文件。")?;
        Ok::<_, &str>(bytes)
    })
    .await
    .map_err(|_| "上传超时，远程文件可能不完整。")??;
    // Do not delete on error: another client could have replaced that path during the transfer.
    Ok(Some(Transfer { name, bytes }))
}

#[tauri::command]
pub(crate) async fn sftp_download(
    app: AppHandle,
    gate: State<'_, TransferGate>,
    target: Target,
    path: String,
    name: String,
) -> Reply<Option<Transfer>> {
    target.validate()?;
    if !valid_path(&path) || !valid_name(&name) {
        return Err("远程文件路径无效。".into());
    }
    let _guard = gate.try_lock().map_err(|_| "已有传输任务。")?;
    let Some(destination) = choose_file(app, Some(suggest_local_name(&name).to_owned())).await?
    else {
        return Ok(None);
    };
    let connection = Connection::open(target).await?;
    let bytes = timeout(
        TRANSFER_LIMIT,
        download(&connection.client, &child_path(&path, &name), &destination),
    )
    .await
    .map_err(|_| "下载超时。")??;
    Ok(Some(Transfer { name, bytes }))
}

async fn download(client: &Sftp, remote: &str, destination: &Path) -> Reply<u64> {
    let kind = client
        .fs()
        .symlink_metadata(remote)
        .await
        .ok()
        .and_then(|meta| meta.file_type());
    if !kind.is_some_and(|kind| kind.is_file()) {
        return Err("远程路径不是可下载的普通文件。".into());
    }
    let input = client
        .open(remote)
        .await
        .map_err(|_| "无法读取远程文件。")?;
    let mut input = Box::pin(TokioCompatFile::new(input));
    let parent = destination.parent().ok_or("下载位置无效。")?;
    // Stage next to the destination and publish only a complete file, without overwriting.
    let temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| "无法在所选位置创建文件。")?;
    let mut output = File::from_std(temp.reopen().map_err(|_| "无法写入文件。")?);
    let bytes = io::copy(&mut input, &mut output)
        .await
        .map_err(|_| "下载中断。")?;
    output.flush().await.map_err(|_| "保存下载失败。")?;
    drop(output);
    temp.persist_noclobber(destination)
        .map_err(|_| "保存失败，请检查权限或选择不同的文件名。")?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_file_names_cannot_escape_the_selected_directory() {
        assert!(valid_name("报价 2026.txt"));
        for name in ["", ".", "..", "../secret", "a/b", "a\\b", "a\nfile", "a\0b"] {
            assert!(!valid_name(name), "{name:?}");
        }
        assert_eq!(child_path("/", "hello world"), "/hello world");
        assert_eq!(child_path("/srv/", "报告.txt"), "/srv/报告.txt");
    }

    #[test]
    fn handles_remote_roots_and_windows_save_name_suggestions() {
        assert!(valid_path(".") && valid_path("/C:/Users/demo"));
        assert!(!valid_path("C:\\Users\\demo"));
        assert_eq!(parent_path("/"), None);
        assert_eq!(parent_path("/home"), Some("/".into()));
        assert_eq!(parent_path("/home/demo/"), Some("/home".into()));
        for name in ["NUL.txt", "COM1.log", "a:b", "a."] {
            assert_eq!(suggest_local_name(name), "download");
        }
        assert_eq!(suggest_local_name("报告.txt"), "报告.txt");
    }
}
