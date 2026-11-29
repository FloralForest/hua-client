import { invoke, isTauri } from "@tauri-apps/api/core";
import { ArrowDownToLine, ArrowUp, ArrowUpToLine, File, Folder, FolderOpen, Link2, LoaderCircle, RefreshCw } from "lucide-preact";
import { useRef, useState } from "preact/hooks";
import type { SidebarView } from "./LeftSidebar";
import type { SshProfile } from "./workspace";

type Entry = { name: string; kind: "directory" | "file" | "other"; size: number | null };
type Directory = { path: string; parent: string | null; entries: Entry[]; truncated: boolean };
type Transfer = { name: string; bytes: number; direction: "up" | "down" };
const formatBytes = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2
  ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

export function RemoteFiles({ profile, view, visible }: { profile?: SshProfile; view: SidebarView; visible: boolean }) {
  const [directory, setDirectory] = useState<Directory>();
  const [history, setHistory] = useState<Transfer[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const pending = useRef(false);
  const desktop = isTauri();
  const target = profile && { host: profile.host, username: profile.username, port: profile.port };
  const sftp = view === "sftp";

  async function run(label: string, work: () => Promise<void>) {
    if (pending.current || !desktop || !target) return;
    pending.current = true;
    setBusy(label);
    setError("");
    try { await work(); }
    catch (cause) { setError(typeof cause === "string" ? cause : "SFTP 操作失败。"); }
    finally { pending.current = false; setBusy(""); }
  }

  const read = (path: string) => run("正在读取目录", async () => {
    setDirectory(await invoke<Directory>("sftp_list", { target, path }));
  });
  const upload = () => {
    if (!directory) return;
    void run("正在上传", async () => {
      const result = await invoke<Omit<Transfer, "direction"> | null>("sftp_upload", { target, path: directory.path });
      if (!result) return;
      setHistory((items) => [{ ...result, direction: "up" as const }, ...items].slice(0, 30));
      setDirectory(await invoke<Directory>("sftp_list", { target, path: directory.path }));
    });
  };
  const download = (name: string) => {
    if (!directory) return;
    void run("正在下载", async () => {
      const result = await invoke<Omit<Transfer, "direction"> | null>("sftp_download", { target, path: directory.path, name });
      if (result) setHistory((items) => [{ ...result, direction: "down" as const }, ...items].slice(0, 30));
    });
  };
  const childPath = (name: string) => `${directory?.path.replace(/\/$/, "")}/${name}`;

  return <section class="files-pane" hidden={!visible || view === "servers"} aria-label={sftp ? "SFTP 传输" : "文件目录"}>
    <header class="pane-heading">
      <span class="pane-title">{sftp ? "SFTP 传输" : "文件目录"}</span>
      <div class="heading-tools">
        {sftp && <button class="icon-button" aria-label="上传文件" title="上传文件" disabled={!directory || !!busy}
          onClick={upload}><ArrowUpToLine size={16} /></button>}
        <button class="icon-button" aria-label="刷新目录" title="刷新目录" disabled={!directory || !!busy}
          onClick={() => directory && void read(directory.path)}><RefreshCw size={16} /></button>
      </div>
    </header>
    {profile && <div class="files-target" title={`${profile.username}@${profile.host}:${profile.port}`}><Link2 size={14} /><span>{profile.name}</span></div>}
    {!directory ? <div class="files-empty">
      <FolderOpen size={26} />
      <p>{!profile ? "请先添加 SSH 连接" : !desktop ? "SFTP 仅在桌面客户端可用" : "尚未读取远程目录"}</p>
      {desktop && profile && <button class="compact-button" disabled={!!busy} onClick={() => void read(".")}>打开远程目录</button>}
    </div> : <>
      <div class="files-path">
        <button class="icon-button" title="上一级" aria-label="上一级" disabled={!directory.parent || !!busy}
          onClick={() => directory.parent && void read(directory.parent)}><ArrowUp size={16} /></button>
        <code title={directory.path}>{directory.path}</code>
      </div>
      <div class="file-list">
        {!directory.entries.length && <p class="file-list-empty">目录为空</p>}
        {directory.entries.map((entry) => <div class="file-row" key={entry.name}>
          {entry.kind === "directory" ? <button class="file-name" type="button" title={entry.name}
            disabled={!!busy} onClick={() => void read(childPath(entry.name))}><Folder size={15} /><span>{entry.name}</span></button>
            : <span class="file-name" title={entry.name}><File size={15} /><span>{entry.name}</span></span>}
          {entry.kind === "file" && entry.size !== null && <small>{formatBytes(entry.size)}</small>}
          {sftp && entry.kind === "file" && <button class="icon-button" type="button" disabled={!!busy}
            aria-label={`下载 ${entry.name}`} title={`下载 ${entry.name}`} onClick={() => download(entry.name)}><ArrowDownToLine size={14} /></button>}
        </div>)}
        {directory.truncated && <p class="file-list-empty">仅显示前 1000 项</p>}
      </div>
    </>}
    {sftp && history.length > 0 && <div class="transfer-history">
      <h2>已完成传输</h2>
      {history.map((item, index) => <div class="transfer-row" key={`${item.name}-${index}`}>
        {item.direction === "up" ? <ArrowUpToLine size={14} /> : <ArrowDownToLine size={14} />}
        <span title={item.name}>{item.name}</span><small>{formatBytes(item.bytes)}</small>
      </div>)}
    </div>}
    {busy && <p class="files-feedback" role="status"><LoaderCircle size={15} class="spin" />{busy}…</p>}
    {error && <div class="files-feedback files-error" role="alert">{error}</div>}
  </section>;
}
