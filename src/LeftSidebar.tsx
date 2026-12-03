import { ChevronDown, LoaderCircle, Pencil, Plug, Plus, RefreshCw, Search, Server, Trash2, Unplug } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { SidebarView } from "./ActivityBar";
import { ConnectionStatus, sshStatusText, type ManagedProfile } from "./api/sshConnection";
import type { SshProfile } from "./workspace";

type Props = {
  hidden: boolean; profiles: SshProfile[]; selected?: SshProfile; activeId?: string;
  busyId?: string; localAvailable: boolean; onConnect: (profile: SshProfile) => void;
  onSelect: (profile: SshProfile) => void; onAdd: () => void;
  onEdit: (profile: SshProfile) => void; onDelete: (profile: SshProfile) => void;
  source: "server" | "local"; onSource: (source: "server" | "local") => void;
  view: SidebarView; children: ComponentChildren;
  managed?: { profiles: ManagedProfile[]; loading: boolean; error: string; pending?: string;
    refresh: () => void };
};

export function LeftSidebar({ hidden, profiles, selected, activeId, busyId, localAvailable, onConnect, onSelect, onAdd, onEdit, onDelete,
  source, onSource, managed, view, children }: Props) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const visible = profiles.filter((item) => [item.name, item.host, item.username].some((value) => value.toLowerCase().includes(search)));

  return <aside id="left-sidebar" class="left-sidebar" aria-label="左侧栏" hidden={hidden}>
    <header class="pane-heading sidebar-heading">
      <h2 class="pane-title">{view === "servers" ? "SSH 服务器" : "文件目录"}</h2>
      {view === "servers" &&
        <div class="heading-tools">
          {managed && <button class="icon-button" title="刷新服务器" aria-label="刷新服务器" disabled={managed.loading || !!managed.pending}
            onClick={managed.refresh}><RefreshCw size={15} class={managed.loading ? "spin" : ""} /></button>}
          <button class="icon-button add-connection" title="添加服务器" aria-label="添加服务器" disabled={managed?.loading || !!managed?.pending}
            onClick={onAdd}><Plus size={18} /></button>
        </div>}
    </header>
    <section id="server-content" class="servers-pane" role="tabpanel" aria-labelledby="activity-servers" hidden={view !== "servers"}>
      <div class="source-row">
        <div class="source-picker"><select aria-label="连接方式" value={source}
          disabled={!!busyId}
          onChange={(event) => onSource(event.currentTarget.value as "server" | "local")}>
          <option value="server">服务端连接</option><option value="local">本机 SSH</option>
        </select><ChevronDown size={12} /></div>
        <span class="connection-count" title="已保存连接数">{profiles.length}</span>
      </div>
      <div class="profile-filter"><label class="filter-box"><Search size={14} />
        <input placeholder="搜索服务器…" aria-label="搜索服务器" value={query} onInput={(event) => setQuery(event.currentTarget.value)} />
      </label></div>
      {managed?.error && <p class="connection-error" role="alert">{managed.error}</p>}
      {managed?.loading && <p class="connection-feedback" role="status"><LoaderCircle size={14} class="spin" />加载连接中…</p>}
      <div class="server-list">
        {!visible.length && !managed?.loading && !managed?.error && <div class="server-empty"><Server size={24} />
          <p>{profiles.length ? "没有匹配的服务器" : "暂无 SSH 连接"}</p>
        </div>}
        {visible.map((profile) => {
          const remote = managed?.profiles.find((item) => item.id === profile.id);
          const connected = activeId === profile.id || remote?.status === ConnectionStatus.CONNECTED;
          const action = connected ? "断开" : "连接";
          const pending = busyId === profile.id;
          const disabled = !!busyId || !!managed?.pending;
          return <div key={profile.id} class={`profile-row ${selected?.id === profile.id ? "chosen" : ""}`} data-active={activeId === profile.id}>
            <button class="profile-select" title={`${profile.username}@${profile.host}:${profile.port}`} aria-pressed={selected?.id === profile.id}
              onClick={() => onSelect(profile)}>
              <span class="profile-icon"><Server size={16} /></span>
              <span class="profile-text"><strong>{profile.name}</strong><small>{profile.username}@{profile.host}:{profile.port}</small>
                {remote && <small class="profile-status"><span class={`status-dot ssh-status-${remote.status}`} />
                  {managed?.pending === profile.id ? "处理中…" : activeId === profile.id ? "当前终端" : sshStatusText[remote.status]}</small>}
              </span>
            </button>
            <div class="profile-tools" aria-label={`${profile.name} 操作`}>
              {/* 原按钮直接切换连接/断开，不再另设重复的断开菜单。 */}
              <button type="button" class="icon-button profile-connect" aria-label={`${action} ${profile.name}`}
                title={source === "local" && !localAvailable ? "本机 SSH 需要桌面客户端" : `${action} ${profile.name}`}
                aria-busy={pending} data-connected={connected}
                disabled={disabled || (managed ? managed.loading || remote?.status === ConnectionStatus.CONNECTING : !localAvailable)}
                onClick={() => onConnect(profile)}>
                {pending ? <LoaderCircle size={15} class="spin" /> : connected ? <Unplug size={15} /> : <Plug size={15} />}
              </button>
              <button type="button" class="icon-button" aria-label={`编辑 ${profile.name}`} title={`编辑 ${profile.name}`}
                disabled={disabled} onClick={() => onEdit(profile)}><Pencil size={14} /></button>
              <button type="button" class="icon-button danger-icon" aria-label={`删除 ${profile.name}`} title={`删除 ${profile.name}`}
                disabled={disabled} onClick={() => onDelete(profile)}><Trash2 size={14} /></button>
            </div>
          </div>;
        })}
      </div>
    </section>
    {children}
  </aside>;
}
