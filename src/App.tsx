import { isTauri } from "@tauri-apps/api/core";
import { Cable, LayoutPanelLeft, MessageSquare, Monitor, Moon, PanelLeft, Plus, Settings, SquareTerminal, Sun, X } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { ChatPane } from "./ChatPane";
import { ConnectionStatus, getConnectionList, type ManagedProfile } from "./api/sshConnection";
import { errorMessage, useConnectionStore } from "./connectionStore";
import { LeftSidebar, sidebarViews, type SidebarView } from "./LeftSidebar";
import { PanelDivider } from "./PanelDivider";
import { SSHConnectionModal } from "./SSHConnectionModal";
import { TerminalPane, type TerminalConnection } from "./TerminalPane";
import { useThemeStore } from "./themeStore";
import { agentUrlKey, normalizeAgentUrl, readAgentUrl, readProfiles, saveProfiles, validProfile, type SshProfile } from "./workspace";
import "./App.css";

type Panel = "sidebar" | "terminal" | "chat";
const railWidth = 44;
const dividerWidth = 5;
const narrowWidth = 820;
const minLeft = 185;
const minRight = 248;
const minTerminal = 300;
const clamp = (width: number, min: number, max: number) => Math.max(min, Math.min(width, max));
type Dialog = { kind: "edit"; profile?: SshProfile } | { kind: "managed"; profile?: ManagedProfile }
  | { kind: "delete"; profile: SshProfile; managed: boolean } | { kind: "settings" };
const sourceKey = "huassh:connection-source:v1";

export default function App() {
  const [localProfiles, setLocalProfiles] = useState(readProfiles);
  const [source, setSource] = useState<"server" | "local">(() => {
    try { return localStorage.getItem(sourceKey) === "local" ? "local" : "server"; } catch { return "server"; }
  });
  const [selectedId, setSelectedId] = useState("");
  const [sidebarView, setSidebarView] = useState<SidebarView>("servers");
  const [panels, setPanels] = useState({ activity: true, sidebar: true, terminal: true, chat: true });
  const [focus, setFocus] = useState<Panel>("terminal");
  const [leftWidth, setLeftWidth] = useState(232);
  const [rightWidth, setRightWidth] = useState(328);
  const [viewport, setViewport] = useState(window.innerWidth);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [formError, setFormError] = useState("");
  const [agentUrl, setAgentUrl] = useState(readAgentUrl);
  const server = useConnectionStore(agentUrl, source === "server");
  const [saving, setSaving] = useState(false);
  const [probe, setProbe] = useState<{ pending: boolean; success?: boolean; text: string }>();
  const probeRequest = useRef<AbortController>();
  const [connection, setConnection] = useState<TerminalConnection>({ status: "idle" });
  const theme = useThemeStore();
  const modal = useRef<HTMLDialogElement>(null);
  const profiles = source === "server" ? server.profiles : localProfiles;
  const selected = profiles.find((item) => item.id === selectedId) ?? profiles[0];
  const managedTarget = source === "server" ? server.profiles.find((item) => item.id === selected?.id) : undefined;

  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  const narrow = viewport < narrowWidth;
  const focusedPanel = panels[focus] ? focus : (["terminal", "sidebar", "chat"] as const).find((panel) => panels[panel]);
  const shown = (panel: Panel) => panels[panel] && (!narrow || focusedPanel === panel);
  const left = shown("sidebar");
  const right = shown("chat");
  const terminal = shown("terminal");
  const leftDivider = !narrow && left && (terminal || right);
  const rightDivider = !narrow && terminal && right;
  const available = viewport - (panels.activity ? railWidth : 0) - dividerWidth * (Number(leftDivider) + Number(rightDivider));
  // When a window shrinks, keep the terminal and both controls usable without losing the requested widths.
  const sideBudget = available - (terminal ? minTerminal : 0);
  const leftPx = clamp(leftWidth, minLeft, Math.min(440, sideBudget - (right ? minRight : 0)));
  const rightPx = clamp(rightWidth, minRight, Math.min(560, sideBudget - (left ? leftPx : 0)));
  const layoutStyle = {
    ...theme.style,
    "--activity-width": panels.activity ? `${railWidth}px` : "0px",
    "--left-width": !left ? "0px" : terminal || right ? `${leftPx}px` : "minmax(0, 1fr)",
    "--terminal-width": terminal || !(left || right) ? "minmax(0, 1fr)" : "0px",
    "--right-width": !right ? "0px" : terminal ? `${rightPx}px` : "minmax(0, 1fr)",
    "--left-divider": leftDivider ? `${dividerWidth}px` : "0px",
    "--right-divider": rightDivider ? `${dividerWidth}px` : "0px",
  };

  function toggle(panel: keyof typeof panels) {
    const next = panel === "activity" ? !panels.activity : !shown(panel);
    setPanels((state) => ({ ...state, [panel]: next }));
    if (next && panel !== "activity") setFocus(panel);
  }

  function openSidebar(view: SidebarView) {
    setSidebarView(view);
    setPanels((state) => ({ ...state, sidebar: true }));
    setFocus("sidebar");
  }

  function open(next: Dialog) {
    setFormError("");
    setProbe(undefined);
    setDialog(next);
  }

  function changeSource(next: "server" | "local") {
    setSource(next);
    setSelectedId("");
    try { localStorage.setItem(sourceKey, next); } catch { /* 当前会话仍可切换。 */ }
  }

  function addConnection() {
    if (source === "server" && (server.pending || server.loading)) return;
    open({ kind: source === "server" ? "managed" : "edit" });
  }

  useEffect(() => {
    if (dialog && dialog.kind !== "managed" && modal.current && !modal.current.open) modal.current.showModal();
    return () => probeRequest.current?.abort();
  }, [dialog]);

  function updateProfiles(items: SshProfile[]) {
    try {
      saveProfiles(items);
      setLocalProfiles(items);
      return true;
    } catch {
      setFormError("无法保存到本地存储。");
      return false;
    }
  }

  async function handleForm(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    if (!dialog || dialog.kind === "managed" || saving) return;
    const fields = new FormData(event.currentTarget);
    if (dialog.kind === "edit") {
      const read = (field: string) => String(fields.get(field) ?? "").trim();
      const profile: SshProfile = {
        id: dialog.profile?.id ?? crypto.randomUUID(), name: read("name"), host: read("host"),
        port: Number(read("port")), username: read("username"),
      };
      if (!validProfile(profile)) {
        setFormError("请输入有效的主机名或 IP、用户名，以及 1–65535 的端口。");
        return;
      }
      const items = dialog.profile
        ? localProfiles.map((item) => item.id === profile.id ? profile : item)
        : [...localProfiles, profile];
      if (!updateProfiles(items)) return;
      setSelectedId(profile.id);
    } else if (dialog.kind === "delete") {
      if (dialog.managed) {
        setSaving(true);
        setFormError("");
        try { await server.remove(dialog.profile.id); }
        catch (cause) { setFormError(errorMessage(cause)); return; }
        finally { setSaving(false); }
      } else if (!updateProfiles(localProfiles.filter((item) => item.id !== dialog.profile.id))) return;
    } else {
      if (server.pending) return;
      try {
        const next = normalizeAgentUrl(String(fields.get("serviceUrl") ?? ""));
        localStorage.setItem(agentUrlKey, next);
        setAgentUrl(next);
      } catch (cause) {
        setFormError(cause instanceof Error && cause.message.startsWith("请输入") ? cause.message : "无法保存服务地址，请检查 URL。");
        return;
      }
    }
    setDialog(null);
  }

  async function testService(input: HTMLFormElement | null) {
    if (!input) return;
    probeRequest.current?.abort();
    const controller = new AbortController();
    probeRequest.current = controller;
    setProbe({ pending: true, text: "正在检查 SSH 服务…" });
    try {
      const host = normalizeAgentUrl(String(new FormData(input).get("serviceUrl") ?? ""));
      await getConnectionList(host, controller.signal, 8_000);
      if (!controller.signal.aborted) setProbe({ pending: false, success: true, text: "SSH 服务可用" });
    } catch (cause) {
      if (!controller.signal.aborted) setProbe({ pending: false, success: false, text: errorMessage(cause) });
    }
  }

  const mode = isTauri() ? "桌面客户端" : "网页预览";
  const status = (connection.mode === "server"
    ? { idle: managedTarget?.status === ConnectionStatus.CONNECTED ? "SSH 已连接 · 终端未打开" : "SSH 未连接",
      connecting: "正在打开服务端终端", running: "服务端终端已打开", closing: "正在关闭终端" }
    : { idle: "SSH 未连接", connecting: "正在启动 SSH", running: "SSH 进程运行中", closing: "正在断开 SSH" })[connection.status];
  const currentTarget = connection.profile ?? selected;
  const target = currentTarget && `${currentTarget.username}@${currentTarget.host}:${currentTarget.port}`;
  const headerButtons = [
    ["activity", "活动栏", "activity-bar", LayoutPanelLeft],
    ["sidebar", "左侧栏", "left-sidebar", PanelLeft],
    ["terminal", "终端", "terminal-panel", SquareTerminal],
    ["chat", "AI 助手", "right-sidebar", MessageSquare],
  ] as const;

  return (
    <main class="workspace" data-theme={theme.name} data-narrow={narrow} style={layoutStyle}>
      <header class="titlebar">
        <div class="brand">
          <span class="brand-mark"><SquareTerminal size={17} /></span>
          <strong>HuaSSH</strong>
        </div>
        <button class="compact-button title-add" title="添加 SSH 连接" aria-label="添加 SSH 连接"
          onClick={addConnection} disabled={source === "server" && (!!server.pending || server.loading)}><Plus size={16} /><span>添加连接</span></button>
        <div class="title-connection" title={target ? `${status} · ${target}` : status}>
          <span class={`status-dot ${connection.status === "running" ? "online" : ""}`} />
          <span class="connection-label">{currentTarget ? <><strong>{currentTarget.name}</strong><code>{target}</code></> : "未选择连接"}</span>
        </div>
        <div class="title-actions">
          <div class="panel-tools" aria-label="面板布局">
            {headerButtons.map(([panel, label, id, Icon]) => {
              const visible = panel === "activity" ? panels.activity : shown(panel);
              const mainView = panel === "terminal" || panel === "chat";
              return <button class={mainView ? "compact-button panel-mode" : "icon-button"} key={panel} type="button" title={`${visible ? "隐藏" : "显示"}${label}`}
                aria-label={`${label}显示切换`} aria-controls={id} aria-pressed={visible}
                onClick={() => toggle(panel)}><Icon size={16} />{mainView && <span>{label}</span>}</button>;
            })}
          </div>
          <button class="icon-button theme-button" type="button" title={theme.name === "dark" ? "切换浅色主题" : "切换深色主题"}
            aria-label="切换主题" onClick={theme.toggle}>{theme.name === "dark" ? <Sun size={16} /> : <Moon size={16} />}</button>
          {!panels.activity && <button class="icon-button" title="服务设置" aria-label="服务设置" onClick={() => open({ kind: "settings" })}><Settings size={16} /></button>}
        </div>
      </header>

      <nav id="activity-bar" class="activity-bar" aria-label="工作台导航" hidden={!panels.activity}>
        {Object.entries(sidebarViews).map(([view, { label, icon: Icon }]) => <button key={view} type="button"
          class={left && view === sidebarView ? "on" : ""} title={label} aria-label={label} aria-pressed={left && view === sidebarView}
          aria-controls="left-sidebar" onClick={() => {
            if (!narrow && left && view === sidebarView) toggle("sidebar");
            else openSidebar(view as SidebarView);
          }}><Icon size={19} /></button>)}
        <div class="activity-spacer" />
        {narrow && <button class={right ? "on" : ""} title="AI 对话" aria-label="AI 对话" aria-pressed={right}
          onClick={() => toggle("chat")}><MessageSquare size={18} /></button>}
        <button class="bottom-activity" title="服务设置" aria-label="服务设置" onClick={() => open({ kind: "settings" })}><Settings size={19} /></button>
      </nav>

      <LeftSidebar hidden={!left} showViewButtons={!panels.activity} view={sidebarView} profiles={profiles} selected={selected}
        source={source} onSource={changeSource} managed={source === "server" ? server : undefined}
        onView={openSidebar} onSelect={(profile) => {
          setSelectedId(profile.id);
          if (narrow) { setFocus("terminal"); setPanels((state) => ({ ...state, terminal: true })); }
        }} onAdd={addConnection} onEdit={(profile) => source === "server"
          ? open({ kind: "managed", profile: server.profiles.find((item) => item.id === profile.id) })
          : open({ kind: "edit", profile })}
        onDelete={(profile) => open({ kind: "delete", profile, managed: source === "server" })} />
      {leftDivider && <div class="divider-left"><PanelDivider label={terminal ? "调整左侧栏宽度" : "调整两侧栏宽度"}
        controls="left-sidebar" direction={1} value={leftPx} min={minLeft}
        max={Math.min(440, sideBudget - (right ? (terminal ? rightPx : minRight) : 0))}
        onResize={setLeftWidth} /></div>}
      <TerminalPane hidden={!terminal} profile={selected} theme={theme.terminal} onConnection={setConnection} onAdd={addConnection}
        server={source === "server" ? {
          base: agentUrl,
          ready: !!managedTarget && !server.loading && !server.pending && managedTarget.status !== ConnectionStatus.CONNECTING,
          connected: managedTarget?.status === ConnectionStatus.CONNECTED,
          ensureConnected: () => managedTarget ? server.ensureConnected(managedTarget) : Promise.reject(new Error("请先选择 SSH 连接。")),
          refresh: server.refresh,
        } : undefined} />
      {rightDivider && <div class="divider-right"><PanelDivider label="调整 AI 助手宽度" controls="right-sidebar" direction={-1}
        value={rightPx} min={minRight} max={Math.min(560, sideBudget - (left ? leftPx : 0))}
        onResize={setRightWidth} /></div>}
      <ChatPane hidden={!right} base={agentUrl} connection={connection} onSettings={() => open({ kind: "settings" })} />

      <footer class="statusbar">
        <span class="status-chip"><Cable size={14} /> HuaSSH</span>
        <span class="footer-session" role="status"><span class={`status-dot ${connection.status === "running" ? "online" : ""}`} /> {status}</span>
        <span class="footer-protocol"><Monitor size={13} /> {mode} <span aria-hidden="true">·</span> UTF-8</span>
      </footer>

      {dialog?.kind === "managed" && <SSHConnectionModal base={agentUrl} profile={dialog.profile} onClose={() => setDialog(null)}
        onSave={async (payload) => {
          const saved = await server.save(payload);
          setSelectedId(saved.id);
          setDialog(null);
        }} />}

      {dialog && dialog.kind !== "managed" && (
        <dialog ref={modal} class="workspace-dialog" aria-labelledby="dialog-title" onClose={() => setDialog(null)}
          onCancel={(event) => { if (saving) event.preventDefault(); }}>
          <form onSubmit={handleForm}>
            <div class="dialog-heading">
              <h2 id="dialog-title">{dialog.kind === "settings" ? "服务设置" : dialog.kind === "delete" ? "删除服务器" : dialog.profile ? "编辑服务器" : "添加服务器"}</h2>
              <button type="button" class="icon-button" title="关闭" aria-label="关闭" disabled={saving} onClick={() => setDialog(null)}><X size={19} /></button>
            </div>
            {dialog.kind === "edit" && (
              <div class="dialog-fields">
                <label>名称<input autoFocus name="name" placeholder="例如：开发服务器" required maxLength={64} defaultValue={dialog.profile?.name} /></label>
                <div class="host-fields">
                  <label>主机<input name="host" placeholder="hostname 或 IP" required maxLength={253} defaultValue={dialog.profile?.host} /></label>
                  <label>端口<input name="port" type="number" min="1" max="65535" required defaultValue={dialog.profile?.port ?? 22} /></label>
                </div>
                <label>用户名<input name="username" placeholder="SSH 用户名" required maxLength={128} defaultValue={dialog.profile?.username} /></label>
              </div>
            )}
            {dialog.kind === "settings" && <div class="dialog-fields">
              <label>服务地址<input autoFocus name="serviceUrl" type="url" required maxLength={512} defaultValue={agentUrl}
                onInput={() => { probeRequest.current?.abort(); setProbe(undefined); }} /></label>
              <div class="service-probe">
                <button type="button" class="compact-button" disabled={probe?.pending} onClick={(event) => void testService(event.currentTarget.form)}>测试连接</button>
                {probe && <span role={probe.success === false ? "alert" : "status"} data-result={probe.success}>{probe.text}</span>}
              </div>
            </div>}
            {dialog.kind === "delete" && <p class="delete-prompt">删除「{dialog.profile.name}」的{dialog.managed ? "服务端" : "本机"}连接配置？</p>}
            {formError && <p class="form-error" role="alert">{formError}</p>}
            <div class="dialog-actions">
              <button type="button" class="compact-button" disabled={saving} onClick={() => setDialog(null)}>取消</button>
              <button type="submit" disabled={saving || (dialog.kind === "settings" && !!server.pending)}
                class={dialog.kind === "delete" ? "danger-button" : "primary-button"}>{saving ? "处理中…" : dialog.kind === "delete" ? "删除" : "保存"}</button>
            </div>
          </form>
        </dialog>
      )}
    </main>
  );
}
