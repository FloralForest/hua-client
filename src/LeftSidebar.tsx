import { Eye, LoaderCircle, Pencil, Plug, Plus, RefreshCw, Search, Server, Trash2, Unplug } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { SidebarView } from "./ActivityBar";
import { ConnectionStatus, sshStatusText, type ManagedProfile } from "./api/sshConnection";
import type { SshProfile } from "./workspace";
import { SoftSelect } from "./SoftSelect";
import { useAdminServerOverview } from "./adminServerOverview";

type Props = {
  hidden: boolean; profiles: SshProfile[]; selected?: SshProfile; activeId?: string;
  busyId?: string; localAvailable: boolean; onConnect: (profile: SshProfile) => void;
  onSelect: (profile: SshProfile) => void; onAdd: () => void;
  onEdit: (profile: SshProfile) => void; onDelete: (profile: SshProfile) => void;
  source: "server" | "local"; onSource: (source: "server" | "local") => void;
  view: SidebarView; children: ComponentChildren;
  administrator?: { base: string; userId: string; username: string };
  managed?: { profiles: ManagedProfile[]; loading: boolean; error: string; pending?: string;
    refresh: () => void };
};

export function LeftSidebar({ hidden, profiles, selected, activeId, busyId, localAvailable, onConnect, onSelect, onAdd, onEdit, onDelete,
  source, onSource, managed, administrator, view, children }: Props) {
  const [query, setQuery] = useState("");
  const overview = useAdminServerOverview(administrator?.base ?? "", !!administrator && !hidden && view === "servers");
  const search = query.trim().toLowerCase();
  const visible = profiles.filter((item) => [item.name, item.host, item.username, administrator?.username ?? ""].some((value) => value.toLowerCase().includes(search)));
  const foreign = administrator ? overview.profiles.filter(item => item.ownerId !== administrator.userId) : [];
  const foreignVisible = foreign.filter(item => [item.name, item.host, item.username, item.ownerId ?? "", item.ownerName ?? "未登记账号"]
    .some(value => value.toLowerCase().includes(search)));
  const count = profiles.length + foreign.length;
  const loading = !!managed?.loading || (!!administrator && overview.loading);
  const overviewError = administrator ? overview.error : "";

  return <aside id="left-sidebar" class="left-sidebar" aria-label="左侧栏" hidden={hidden}>
    <header class="pane-heading sidebar-heading">
      <h2 class="pane-title">{view === "servers" ? "SSH 服务器" : "文件目录"}</h2>
      {view === "servers" &&
        <div class="heading-tools">
          {managed && <button class="icon-button" title="刷新服务器" aria-label="刷新服务器" disabled={loading || !!managed.pending}
            onClick={() => { managed.refresh(); if (administrator) overview.refresh(); }}><RefreshCw size={15} class={loading ? "spin" : ""} /></button>}
          <button class="icon-button add-connection" title="添加服务器" aria-label="添加服务器" disabled={managed?.loading || !!managed?.pending}
            onClick={onAdd}><Plus size={18} /></button>
        </div>}
    </header>
    <section id="server-content" class="servers-pane" role="tabpanel" aria-labelledby="activity-servers" hidden={view !== "servers"}>
      <div class="source-row">
        <div class="source-picker"><SoftSelect label="连接方式" value={source} quiet disabled={!!busyId}
          onChange={(next) => onSource(next as "server" | "local")}
          options={[{ value: "server", label: "服务端连接" }, { value: "local", label: "本机 SSH" }]} /></div>
        <span class="connection-count" title={administrator ? "全部未删除服务器" : "已保存连接数"}>{count}</span>
      </div>
      <div class="profile-filter"><label class="filter-box"><Search size={14} />
        <input placeholder={administrator ? "搜索服务器或所属账号…" : "搜索服务器…"} aria-label="搜索服务器" value={query} onInput={(event) => setQuery(event.currentTarget.value)} />
      </label></div>
      {managed?.error && <p class="connection-error" role="alert">{managed.error}</p>}
      {overviewError && <p class="connection-error" role="alert">{overviewError}</p>}
      {loading && <p class="connection-feedback" role="status"><LoaderCircle size={14} class="spin" />加载连接中…</p>}
      <div class="server-list">
        {!visible.length && !foreignVisible.length && !loading && !managed?.error && !overviewError && <div class="server-empty"><Server size={24} />
          <p>{count ? "没有匹配的服务器" : "暂无 SSH 连接"}</p>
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
                {administrator && <small class="profile-owner" title={`所属账号：${administrator.username}`}>所属：{administrator.username}</small>}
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
        {/* 他人服务器只展示归属摘要，没有选择、连接或写操作回调。 */}
        {foreignVisible.map(profile => {
          const owner = profile.ownerName || `未登记账号（${profile.ownerId || "无归属 ID"}）`;
          return <div key={`overview-${profile.id}`} class="profile-row readonly-profile" aria-label={`服务器 ${profile.name}，所属 ${owner}，只读`}>
            <div class="profile-select">
              <span class="profile-icon"><Server size={16} /></span>
              <span class="profile-text"><strong title={profile.name}>{profile.name}</strong>
                <small title={`${profile.username}@${profile.host}:${profile.port}`}>{profile.username}@{profile.host}:{profile.port}</small>
                <small class="profile-owner" title={`所属账号：${owner}；用户 ID：${profile.ownerId || "无"}`}>所属：{owner}</small>
                <small class="profile-status"><span class={`status-dot ssh-status-${profile.status}`} />{sshStatusText[profile.status]}<span class="readonly-label">只读</span></small>
              </span>
              <span class="overview-icon" title="他人服务器，仅查看摘要"><Eye size={14} /></span>
            </div>
          </div>;
        })}
      </div>
    </section>
    {children}
  </aside>;
}
