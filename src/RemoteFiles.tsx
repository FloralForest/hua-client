import { invoke, isTauri } from "@tauri-apps/api/core";
import { ArrowDownToLine, ArrowUp, ArrowUpToLine, Home, File, Folder, FolderOpen, Link2, LoaderCircle, RefreshCw, Search } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { errorMessage } from "./connectionStore";
import { DirectoryCache, readRemoteDirectory, type RemoteDirectory } from "./remoteDirectory";
import type { TerminalConnection } from "./TerminalPane";
import type { SshProfile } from "./workspace";

type Transfer = { name: string; bytes: number; direction: "up" | "down" };
type Props = { profile?: SshProfile; connection: TerminalConnection; source: "server" | "local";
  visible: boolean; revision: number };
const formatBytes = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2
  ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

export function RemoteFiles({ profile, connection, source, visible, revision }: Props) {
  const [directory, setDirectory] = useState<RemoteDirectory>();
  const [history, setHistory] = useState<Transfer[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [path, setPath] = useState("");
  const [filter, setFilter] = useState("");
  const pending = useRef(false);
  const refreshed = useRef(0);
  const invalidated = useRef(revision);
  const warmTimer = useRef<number>();
  const life = useRef(new AbortController());
  const desktop = isTauri() && source === "local";
  const bound = source === "server" && connection.mode === "server" && connection.status === "running"
    && !!connection.sessionId && !!connection.base;
  const target = profile && { host: profile.host, username: profile.username, port: profile.port };
  const canRead = !!target && (desktop || bound);
  const cache = useRef<DirectoryCache>();
  cache.current ??= new DirectoryCache((next) => desktop ? invoke<RemoteDirectory>("sftp_list", { target, path: next })
    : readRemoteDirectory(connection.base!, profile!.id, next, life.current.signal));

  useEffect(() => () => { life.current.abort(); window.clearTimeout(warmTimer.current); cache.current?.clear(); }, []);
  useEffect(() => { if (!visible) window.clearTimeout(warmTimer.current); }, [visible]);

  async function run(label: string, work: () => Promise<void>) {
    if (pending.current || !canRead) return;
    pending.current = true;
    setBusy(label);
    setError("");
    try { await work(); }
    catch (cause) { if (!life.current.signal.aborted) setError(typeof cause === "string" ? cause : errorMessage(cause)); }
    finally {
      pending.current = false;
      if (!life.current.signal.aborted) setBusy("");
    }
  }

  const list = (next: string, force = false) => cache.current!.load(next, force);

  const read = (next: string, force = false) => run("读取目录", async () => {
    window.clearTimeout(warmTimer.current);
    const result = await list(next, force);
    if (life.current.signal.aborted) return;
    setDirectory(result);
    refreshed.current = revision;
    setPath(result.path);
    setFilter("");
  });

  useEffect(() => {
    // 独立 SFTP 通道不占 Shell；用户输入和 AI 执行期间也可读取，隐藏目录视图时不主动查询。
    if (visible && canRead && !directory && !error) void read(".");
  }, [visible, canRead, directory, error]);

  useEffect(() => {
    if (revision !== invalidated.current) { cache.current!.clear(); invalidated.current = revision; }
    if (visible && canRead && directory && !busy && revision > refreshed.current) {
      refreshed.current = revision;
      void read(directory.path, true);
    }
  }, [revision, visible, canRead, directory, busy]);

  const cancelWarm = () => window.clearTimeout(warmTimer.current);
  const warm = (next: string) => {
    cancelWarm();
    if (canRead && !busy) warmTimer.current = window.setTimeout(() => cache.current?.prefetch(next), 120);
  };

  const upload = () => {
    if (!directory) return;
    void run("上传文件", async () => {
      const result = await invoke<Omit<Transfer, "direction"> | null>("sftp_upload", { target, path: directory.path });
      if (!result || life.current.signal.aborted) return;
      setHistory((items) => [{ ...result, direction: "up" as const }, ...items].slice(0, 30));
      cache.current!.clear();
      setDirectory(await list(directory.path, true));
    });
  };
  const download = (name: string) => {
    if (!directory) return;
    void run("下载文件", async () => {
      const result = await invoke<Omit<Transfer, "direction"> | null>("sftp_download", { target, path: directory.path, name });
      if (result && !life.current.signal.aborted) setHistory((items) => [{ ...result, direction: "down" as const }, ...items].slice(0, 30));
    });
  };

  return <section id="files-content" class="files-pane" role="tabpanel" hidden={!visible} aria-labelledby="activity-files">
    <header class="pane-heading files-heading">
      <span class="files-target" title={profile ? `${profile.username}@${profile.host}:${profile.port}` : undefined}>
        <Link2 size={14} /><span>{profile?.name ?? "未选择服务器"}</span>
      </span>
      <div class="heading-tools">
        {desktop && <button class="icon-button" aria-label="上传文件" title="上传文件" disabled={!directory || !!busy} onClick={upload}><ArrowUpToLine size={15} /></button>}
        <button class="icon-button" aria-label="用户主目录" title="用户主目录" disabled={!canRead || !!busy}
          onClick={() => void read(".")}><Home size={15} /></button>
        <button class="icon-button" aria-label="刷新目录" title="刷新目录" disabled={!canRead || !!busy}
          onClick={() => void read(directory?.path ?? ".", true)}><RefreshCw size={15} class={busy ? "spin" : ""} /></button>
      </div>
    </header>
    <form class="files-path" onSubmit={(event) => { event.preventDefault(); if (path) void read(path); }}>
      <button type="button" class="icon-button" title="上一级" aria-label="上一级" disabled={!directory?.parent || !!busy || !canRead}
        onClick={() => directory?.parent && void read(directory.parent)}><ArrowUp size={15} /></button>
      <input aria-label="远程目录路径" placeholder="/" value={path} disabled={!canRead || !!busy}
        onInput={(event) => setPath(event.currentTarget.value)} />
    </form>
    {directory && <label class="file-filter"><Search size={14} /><input aria-label="筛选文件" placeholder="筛选文件…"
      value={filter} onInput={(event) => setFilter(event.currentTarget.value)} /></label>}
    {!directory ? <div class="files-empty"><FolderOpen size={30} />
      <p>{busy ? "读取目录中…" : !profile ? "未选择服务器" : !desktop && !bound ? "终端尚未打开"
        : error ? "目录读取失败" : "远程文件"}</p>
    </div> : <div class="file-list">
      {directory.entries.filter((entry) => entry.name.toLowerCase().includes(filter.trim().toLowerCase())).map((entry) => <div class="file-row" key={entry.name}>
        {entry.kind === "directory" ? <button class="file-name" type="button" title={entry.name} disabled={!!busy || !canRead}
          onMouseEnter={() => warm(`${directory.path.replace(/\/$/, "")}/${entry.name}`)} onMouseLeave={cancelWarm}
          onFocus={() => warm(`${directory.path.replace(/\/$/, "")}/${entry.name}`)} onBlur={cancelWarm}
          onClick={() => void read(`${directory.path.replace(/\/$/, "")}/${entry.name}`)}><Folder size={16} /><span>{entry.name}</span></button>
          : <span class="file-name" title={entry.name}><File size={16} /><span>{entry.name}</span></span>}
        {entry.kind === "file" && entry.size !== null && <small>{formatBytes(entry.size)}</small>}
        {desktop && entry.kind === "file" && <button class="icon-button" type="button" disabled={!!busy}
          aria-label={`下载 ${entry.name}`} title={`下载 ${entry.name}`} onClick={() => download(entry.name)}><ArrowDownToLine size={14} /></button>}
      </div>)}
      {!directory.entries.length && <p class="file-list-empty">目录为空</p>}
      {!!filter && !directory.entries.some((entry) => entry.name.toLowerCase().includes(filter.trim().toLowerCase())) && <p class="file-list-empty">没有匹配的文件</p>}
      {directory.truncated && <p class="file-list-empty">仅显示前 1000 项</p>}
    </div>}
    {history.length > 0 && <div class="transfer-history"><h2>已完成传输</h2>
      {history.map((item, index) => <div class="transfer-row" key={`${item.name}-${index}`}>
        {item.direction === "up" ? <ArrowUpToLine size={14} /> : <ArrowDownToLine size={14} />}
        <span title={item.name}>{item.name}</span><small>{formatBytes(item.bytes)}</small>
      </div>)}
    </div>}
    {busy && <p class="files-feedback" role="status"><LoaderCircle size={14} class="spin" />{busy}…</p>}
    {error && <div class="files-feedback files-error" role="alert">{error}</div>}
    <footer class="files-summary">{directory ? `${directory.entries.length} 项` : ""}<span>SFTP</span></footer>
  </section>;
}
