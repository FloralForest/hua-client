import { isTauri } from "@tauri-apps/api/core";
import { lazy, Suspense } from "preact/compat";
import { Monitor, Moon, PanelLeft, PanelRight, Settings, SquareTerminal, Sun, X } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { ActivityBar, type SidebarView } from "./ActivityBar";
import { ChatPane } from "./ChatPane";
import { ConnectionStatus, getConnectionList, type ManagedProfile } from "./api/sshConnection";
import { errorMessage, useConnectionStore } from "./connectionStore";
import { LeftSidebar } from "./LeftSidebar";
import { RemoteFiles } from "./RemoteFiles";
import { PanelDivider } from "./PanelDivider";
import { SSHConnectionModal } from "./SSHConnectionModal";
import { TerminalPane, type TerminalConnection, type TerminalController } from "./TerminalPane";
import { forgetTerminal, reloadTerminalTarget } from "./terminalRestore";
import { useThemeStore } from "./themeStore";
import { agentUrlKey, normalizeAgentUrl, readAgentUrl, readProfiles, saveProfiles, validProfile, type SshProfile } from "./workspace";
import "./App.css";

type Panel = "sidebar" | "terminal" | "chat";
const dividerWidth = 5;
const activityWidth = 44;
const narrowWidth = 820;
const minLeft = 185;
const minRight = 248;
const minTerminal = 300;
const clamp = (width: number, min: number, max: number) => Math.max(min, Math.min(width, max));
type Dialog = { kind: "edit"; profile?: SshProfile } | { kind: "managed"; profile?: ManagedProfile }
  | { kind: "delete"; profile: SshProfile; managed: boolean } | { kind: "settings" };
const sourceKey = "huassh:connection-source:v1";
const DiagramWorkspace = lazy(() => import("./diagram/DiagramWorkspace"));
const ServerMonitor = lazy(() => import("./monitor/ServerMonitor"));

export default function App() {
  const [localProfiles, setLocalProfiles] = useState(readProfiles);
  const [source, setSource] = useState<"server" | "local">(() => {
    try { return localStorage.getItem(sourceKey) === "local" ? "local" : "server"; } catch { return "server"; }
  });
  const [selectedId, setSelectedId] = useState("");
  const [sidebarView, setSidebarView] = useState<SidebarView>("servers");
  const [visitedDiagram, setVisitedDiagram] = useState(false);
  const [visitedMonitor, setVisitedMonitor] = useState(false);
  const drawing = sidebarView === "diagram";
  const monitoring = sidebarView === "monitor";
  const standalone = drawing || monitoring;
  const [panels, setPanels] = useState({ sidebar: true, terminal: true, chat: true });
  const [focus, setFocus] = useState<Panel>("terminal");
  const [leftWidth, setLeftWidth] = useState(232);
  const [rightWidth, setRightWidth] = useState(370);
  const [viewport, setViewport] = useState(window.innerWidth);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [formError, setFormError] = useState("");
  const [agentUrl, setAgentUrl] = useState(readAgentUrl);
  const server = useConnectionStore(agentUrl, source === "server" || monitoring);
  const [saving, setSaving] = useState(false);
  const [probe, setProbe] = useState<{ pending: boolean; success?: boolean; text: string }>();
  const probeRequest = useRef<AbortController>();
  const [connection, setConnection] = useState<TerminalConnection>({ status: "idle" });
  const terminalController = useRef<TerminalController>(null);
  const terminalAction = useRef(false);
  // 只在页面初始化时读取导航类型和恢复指针，后续渲染不能清掉新打开的终端标记。
  const [initialReloadTarget] = useState(reloadTerminalTarget);
  const reloadTarget = useRef(initialReloadTarget);
  const [terminalActionId, setTerminalActionId] = useState<string>();
  const [filesRevision, setFilesRevision] = useState(0);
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
  const shown = (panel: Panel) => !standalone && panels[panel] && (!narrow || focusedPanel === panel);
  const left = shown("sidebar");
  const right = shown("chat");
  const terminal = shown("terminal");
  const leftDivider = !narrow && left && (terminal || right);
  const rightDivider = !narrow && terminal && right;
  const available = viewport - activityWidth - dividerWidth * (Number(leftDivider) + Number(rightDivider));
  // When a window shrinks, keep the terminal and both controls usable without losing the requested widths.
  const sideBudget = available - (terminal ? minTerminal : 0);
  const leftPx = clamp(leftWidth, minLeft, Math.min(440, sideBudget - (right ? minRight : 0)));
  const rightPx = clamp(rightWidth, minRight, Math.min(560, sideBudget - (left ? leftPx : 0)));
  const layoutStyle = {
    ...theme.style,
    "--activity-width": `${activityWidth}px`,
    "--left-width": !left ? "0px" : terminal || right ? `${leftPx}px` : "minmax(0, 1fr)",
    "--terminal-width": terminal || !(left || right) ? "minmax(0, 1fr)" : "0px",
    "--right-width": !right ? "0px" : terminal ? `${rightPx}px` : "minmax(0, 1fr)",
    "--left-divider": leftDivider ? `${dividerWidth}px` : "0px",
    "--right-divider": rightDivider ? `${dividerWidth}px` : "0px",
  };

  function toggle(panel: keyof typeof panels) {
    const next = !shown(panel);
    setPanels((state) => ({ ...state, [panel]: next }));
    if (next) setFocus(panel);
  }

  function selectSidebar(view: SidebarView) {
    // 竖栏始终独立保留；点击功能时恢复内容侧栏，窄屏下也能直接切换到对应面板。
    setSidebarView(view);
    if (view === "diagram") setVisitedDiagram(true);
    if (view === "monitor") setVisitedMonitor(true);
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

  async function toggleTerminal(profile: SshProfile) {
    if (terminalAction.current || !terminalController.current) return;
    const managed = source === "server" ? server.profiles.find((item) => item.id === profile.id) : undefined;
    if (source === "server" ? !managed || server.loading || !!server.pending
      || managed.status === ConnectionStatus.CONNECTING : !isTauri()) return;
    const activeTarget = connection.status === "running" && connection.profile?.id === profile.id
      && connection.mode === source && (source === "local" || connection.base === agentUrl);
    const closing = activeTarget || managed?.status === ConnectionStatus.CONNECTED;
    if (!closing) {
      setSelectedId(profile.id);
      setFocus("terminal");
      setPanels((state) => ({ ...state, terminal: true }));
    }
    // 同步锁住行操作，防止快速双击在状态渲染前重复建立终端。
    terminalAction.current = true;
    setTerminalActionId(profile.id);
    try {
      if (closing) {
        // 一个按钮完成 Shell 关闭和 SSH 断开；只有关闭确认后才继续断开底层连接。
        if (!await terminalController.current.close(profile.id, managed ? agentUrl : undefined)) return;
        if (managed) await server.disconnect(managed);
        return;
      }
      await terminalController.current.toggle(profile, managed ? {
        base: agentUrl, ensureConnected: () => server.ensureConnected(managed), refresh: server.refresh,
      } : undefined);
    } finally { terminalAction.current = false; setTerminalActionId(undefined); }
  }

  async function openConnectedTerminal(profile: ManagedProfile) {
    if (source !== "server" || terminalAction.current || !terminalController.current || server.loading || server.pending
      || profile.status !== ConnectionStatus.CONNECTED) return;
    terminalAction.current = true;
    setTerminalActionId(profile.id);
    setSelectedId(profile.id);
    setFocus("terminal");
    setPanels((state) => ({ ...state, terminal: true }));
    try {
      await terminalController.current.open(profile, {
        base: agentUrl,
        // 此入口只复用已有 SSH；过期状态交给 open 接口报错，不能悄悄重新认证。
        ensureConnected: async () => {}, refresh: server.refresh,
      });
    } finally { terminalAction.current = false; setTerminalActionId(undefined); }
  }

  useEffect(() => {
    const previous = reloadTarget.current;
    if (!previous) return;
    if (source !== "server" || previous.base !== agentUrl) { reloadTarget.current = undefined; forgetTerminal(previous); return; }
    if (server.loading || server.error || server.pending || terminalAction.current || connection.status !== "idle") return;
    reloadTarget.current = undefined;
    forgetTerminal(previous);
    const profile = server.profiles.find((item) => item.id === previous.profileId);
    // 强刷只尝试一次，只重开本标签页自己的目标；不自动连接已断开的 SSH，也不扫描其他已连接服务器。
    if (profile?.status === ConnectionStatus.CONNECTED) void openConnectedTerminal(profile);
  }, [source, agentUrl, server.loading, server.error, server.pending, server.profiles, connection.status]);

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
  // 文件目录跟随实际运行的终端，不把侧栏的候选选择误当成当前操作服务器。
  const filesSource = connection.status !== "idle" && connection.mode ? connection.mode : source;
  const filesKey = JSON.stringify([filesSource, currentTarget?.id, currentTarget?.host, currentTarget?.port,
    currentTarget?.username, connection.sessionId, connection.base]);
  const headerButtons = [
    ["sidebar", "左侧栏", "left-sidebar", PanelLeft],
    ["terminal", "终端", "terminal-panel", SquareTerminal],
    ["chat", "AI 助手", "right-sidebar", PanelRight],
  ] as const;

  return (
    <main class="workspace" data-theme={theme.name} data-narrow={narrow} style={layoutStyle}>
      <header class="titlebar">
        <div class="brand">
          <span class="brand-mark"><SquareTerminal size={17} /></span>
          <strong>HuaSSH</strong>
        </div>
        <span class="workspace-caption">{drawing ? "流程图工作台" : monitoring ? "服务器监控" : "远程工作台"}</span>
        <div class="title-spacer" />
        <div class="title-actions">
          <div class="panel-tools" aria-label="面板布局" hidden={standalone}>
            {headerButtons.map(([panel, label, id, Icon]) => {
              const visible = shown(panel);
              return <button class="icon-button" key={panel} type="button" title={`${visible ? "隐藏" : "显示"}${label}`}
                aria-label={`${label}显示切换`} aria-controls={id} aria-pressed={visible}
                onClick={() => toggle(panel)}><Icon size={17} /></button>;
            })}
          </div>
          <button class="icon-button theme-button" type="button" title={theme.name === "dark" ? "切换浅色主题" : "切换深色主题"}
            aria-label="切换主题" onClick={theme.toggle}>{theme.name === "dark" ? <Sun size={16} /> : <Moon size={16} />}</button>
          <button class="icon-button" title="服务设置" aria-label="服务设置" onClick={() => open({ kind: "settings" })}><Settings size={17} /></button>
        </div>
      </header>

      <ActivityBar view={sidebarView} expanded={standalone || left} onSelect={selectSidebar} />
      <LeftSidebar hidden={!left} profiles={profiles} selected={selected}
        activeId={connection.status === "running" && connection.mode === source
          && (source === "local" || connection.base === agentUrl) ? connection.profile?.id : undefined}
        busyId={terminalActionId} localAvailable={isTauri()} onConnect={(profile) => void toggleTerminal(profile)}
        view={sidebarView}
        source={source} onSource={changeSource} managed={source === "server" ? server : undefined}
        onSelect={(profile) => {
          setSelectedId(profile.id);
          if (narrow) { setFocus("terminal"); setPanels((state) => ({ ...state, terminal: true })); }
        }} onAdd={addConnection} onEdit={(profile) => source === "server"
          ? open({ kind: "managed", profile: server.profiles.find((item) => item.id === profile.id) })
          : open({ kind: "edit", profile })}
        onDelete={(profile) => open({ kind: "delete", profile, managed: source === "server" })}>
        <RemoteFiles key={filesKey} profile={currentTarget} connection={connection} source={filesSource}
          visible={left && sidebarView === "files"}
          revision={filesRevision + (connection.commandRevision ?? 0)} />
      </LeftSidebar>
      {leftDivider && <div class="divider-left"><PanelDivider label={terminal ? "调整左侧栏宽度" : "调整两侧栏宽度"}
        controls="left-sidebar" direction={1} value={leftPx} min={minLeft}
        max={Math.min(440, sideBudget - (right ? (terminal ? rightPx : minRight) : 0))}
        onResize={setLeftWidth} /></div>}
      <TerminalPane hidden={!terminal} profile={selected} theme={theme.terminal} onConnection={setConnection}
        controller={terminalController}
        onOpen={() => { if (managedTarget) void openConnectedTerminal(managedTarget); }} opening={terminalActionId !== undefined || server.loading || !!server.pending}
        server={source === "server" ? {
          base: agentUrl,
          connected: managedTarget?.status === ConnectionStatus.CONNECTED,
        } : undefined} />
      {rightDivider && <div class="divider-right"><PanelDivider label="调整 AI 助手宽度" controls="right-sidebar" direction={-1}
        value={rightPx} min={minRight} max={Math.min(560, sideBudget - (left ? leftPx : 0))}
        onResize={setRightWidth} /></div>}
      <aside id="right-sidebar" class="tools-pane" aria-label="工具区" hidden={!right}>
        <ChatPane hidden={false} base={agentUrl} connection={connection} historyTarget={currentTarget}
          onComplete={() => setFilesRevision((value) => value + 1)} />
      </aside>

      {/* 监控独立挂载，隐藏时停止采样；切换功能不关闭 SSH 或清空终端/绘图。 */}
      {visitedMonitor && <section id="monitor-content" class="monitor-view" role="tabpanel" aria-labelledby="activity-monitor" hidden={!monitoring}>
        <Suspense fallback={<p class="monitor-loading" role="status">正在加载服务器监控…</p>}>
          <ServerMonitor key={agentUrl} base={agentUrl} visible={monitoring} theme={theme.name} profiles={server.profiles}
            preferredId={connection.mode === "server" ? connection.profile?.id : managedTarget?.id}
            loading={server.loading} error={server.error} onRefreshProfiles={server.refresh}
            onOpenServer={(id) => { changeSource("server"); setSelectedId(id ?? ""); selectSidebar("servers"); }} />
        </Suspense>
      </section>}

      {/* 切换功能只隐藏画布，不卸载 iframe；SSH 组件也保留挂载，不重连、不清空双方草稿。 */}
      {visitedDiagram && <section id="diagram-content" class="diagram-view" role="tabpanel" aria-labelledby="activity-diagram"
        inert={!drawing} data-inactive={!drawing || undefined}>
        <Suspense fallback={<p class="diagram-loading" role="status">正在加载流程图…</p>}>
          <DiagramWorkspace key={agentUrl} base={agentUrl} theme={theme.name} />
        </Suspense>
      </section>}

      <footer class="statusbar">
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
