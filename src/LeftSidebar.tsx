import { ChevronRight, Files, FolderUp, LoaderCircle, Pencil, Plug, Plus, RefreshCw, Search, Server, Trash2, Unplug } from "lucide-preact";
import { useRef, useState } from "preact/hooks";
import { ConnectionStatus, sshStatusText, type ManagedProfile } from "./api/sshConnection";
import { RemoteFiles } from "./RemoteFiles";
import type { SshProfile } from "./workspace";

export const sidebarViews = {
  servers: { label: "SSH 服务器", icon: Server },
  files: { label: "文件目录", icon: Files },
  sftp: { label: "SFTP 传输", icon: FolderUp },
} as const;
export type SidebarView = keyof typeof sidebarViews;

type Props = {
  hidden: boolean;
  showViewButtons: boolean;
  view: SidebarView;
  profiles: SshProfile[];
  selected?: SshProfile;
  onView: (view: SidebarView) => void;
  onSelect: (profile: SshProfile) => void;
  onAdd: () => void;
  onEdit: (profile: SshProfile) => void;
  onDelete: (profile: SshProfile) => void;
  source: "server" | "local";
  onSource: (source: "server" | "local") => void;
  managed?: { profiles: ManagedProfile[]; loading: boolean; error: string; pending?: string;
    refresh: () => void; toggle: (profile: ManagedProfile) => Promise<void> };
};

export function LeftSidebar({ hidden, showViewButtons, view, profiles, selected, onView, onSelect, onAdd, onEdit, onDelete,
  source, onSource, managed }: Props) {
  const [query, setQuery] = useState("");
  const filterInput = useRef<HTMLInputElement>(null);
  const search = query.trim().toLowerCase();
  const visible = profiles.filter((item) => [item.name, item.host, item.username].some((value) => value.toLowerCase().includes(search)));

  return <aside id="left-sidebar" class="left-sidebar" aria-label="左侧栏" hidden={hidden}>
    {showViewButtons && <div class="sidebar-view-tools" aria-label="侧栏视图">
      {Object.entries(sidebarViews).map(([key, { label, icon: Icon }]) => <button key={key} type="button"
        class="icon-button" aria-label={label} title={label} aria-pressed={view === key}
        onClick={() => onView(key as SidebarView)}><Icon size={17} /></button>)}
    </div>}
    <section class="servers-pane" aria-label="SSH 连接配置" hidden={view !== "servers"}>
      <header class="pane-heading">
        <span class="pane-title">SSH 服务器</span>
        <div class="heading-tools">
          {managed && <button class="icon-button" title="刷新服务器" aria-label="刷新服务器" disabled={managed.loading || !!managed.pending}
            onClick={managed.refresh}><RefreshCw size={16} /></button>}
          <button class="icon-button" title="添加服务器" aria-label="添加服务器" disabled={managed?.loading || !!managed?.pending}
            onClick={onAdd}><Plus size={18} /></button>
        </div>
      </header>
      <div class="connection-source" role="group" aria-label="连接存储位置">
        <button type="button" class="compact-button" aria-pressed={source === "server"} onClick={() => onSource("server")}>服务端</button>
        <button type="button" class="compact-button" aria-pressed={source === "local"} onClick={() => onSource("local")}>本机</button>
      </div>
      <div class="profile-filter">
        <label class="filter-box"><Search size={15} /><input ref={filterInput} placeholder="搜索服务器…" aria-label="搜索服务器"
          value={query} onInput={(event) => setQuery(event.currentTarget.value)} /></label>
      </div>
      <div class="list-heading"><ChevronRight size={13} /> 已保存连接 <span>{profiles.length}</span></div>
      {managed?.error && <p class="connection-error" role="alert">{managed.error}</p>}
      {managed?.loading && <p class="connection-feedback" role="status"><LoaderCircle size={14} class="spin" /> 正在加载连接…</p>}
      <div class="server-list">
        {!visible.length && !managed?.loading && !managed?.error && <div class="server-empty">
          <Server size={23} />
          <p>{profiles.length ? "未找到匹配的服务器" : "暂无 SSH 连接"}</p>
          {!profiles.length && <button class="compact-button" onClick={onAdd}><Plus size={14} /> 新建连接</button>}
        </div>}
        {visible.map((profile) => {
          const remote = managed?.profiles.find((item) => item.id === profile.id);
          const connected = remote?.status === ConnectionStatus.CONNECTED;
          const label = `${connected ? "断开" : "连接"}服务端 ${profile.name}`;
          return <div key={profile.id} class={`profile-row ${selected?.id === profile.id ? "chosen" : ""}`}>
          <button class="profile-select" title={`${profile.username}@${profile.host}:${profile.port}`} aria-pressed={selected?.id === profile.id}
            onClick={() => onSelect(profile)}>
            <span class="profile-icon"><Server size={15} /></span>
            <span class="profile-text"><strong>{profile.name}</strong><small>{profile.host}:{profile.port}</small>
              {remote && <small class="profile-status"><span class={`status-dot ssh-status-${remote.status}`} />
                {managed?.pending === profile.id ? "处理中…" : sshStatusText[remote.status]}</small>}</span>
          </button>
          <div class="profile-tools">
            {remote && <button class="icon-button" type="button" title={label} aria-label={label} disabled={!!managed?.pending}
              onClick={() => void managed?.toggle(remote)}>{connected ? <Unplug size={14} /> : <Plug size={14} />}</button>}
            <button class="icon-button" title="编辑服务器" aria-label={`编辑 ${profile.name}`} disabled={!!managed?.pending} onClick={() => onEdit(profile)}><Pencil size={14} /></button>
            <button class="icon-button danger-icon" title="删除服务器" aria-label={`删除 ${profile.name}`} disabled={!!managed?.pending} onClick={() => onDelete(profile)}><Trash2 size={14} /></button>
          </div>
        </div>; })}
      </div>
    </section>
    <RemoteFiles key={JSON.stringify(selected ? [selected.id, selected.host, selected.port, selected.username] : null)}
      profile={selected} view={view} visible={!hidden} />
  </aside>;
}
