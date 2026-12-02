import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { ArrowRight, CircleDot, LoaderCircle, Plug, SquareTerminal, Terminal as TerminalIcon, Trash2, Unplug } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { openTerminal, closeTerminal, type TerminalSize } from "./api/sshTerminal";
import { errorMessage } from "./connectionStore";
import { remoteTerminal } from "./remoteTerminal";
import type { SshProfile } from "./workspace";

type StreamEvent = { kind: "output"; bytes: number[] } | { kind: "closed"; code: number | null };
export type TerminalStatus = "idle" | "connecting" | "running" | "closing";
type Mode = "server" | "local";
export type TerminalConnection = { status: TerminalStatus; profile?: SshProfile; mode?: Mode; sessionId?: string; base?: string };
type Transport = {
  mode: Mode;
  sessionId?: string;
  base?: string;
  write?: (data: string) => Promise<void>;
  resize?: (size: TerminalSize) => void;
  close?: (keepalive?: boolean) => Promise<void>;
  writes: Promise<void>;
  queued: number;
};
type Props = {
  hidden: boolean;
  profile: SshProfile | undefined;
  server?: { base: string; ready: boolean; connected: boolean; ensureConnected: () => Promise<void>; refresh: () => void };
  theme: ITheme;
  onAdd: () => void;
  onConnection: (connection: TerminalConnection) => void;
};

export function TerminalPane({ hidden, profile, server, theme, onAdd, onConnection }: Props) {
  const surface = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const current = useRef<Transport | null>(null);
  const inputEnabled = useRef(false);
  const [status, setStatus] = useState<TerminalStatus>("idle");
  const [lastProfile, setLastProfile] = useState<SshProfile>();
  const [lastSource, setLastSource] = useState<string>();
  const [error, setError] = useState("");
  const desktop = isTauri();
  const active = status !== "idle";
  const target = active ? lastProfile : profile;
  const source = server ? server.base : "local";
  const mode = active ? current.current?.mode : server ? "server" : "local";
  const canOpen = !!profile && (server ? server.ready : desktop);

  useEffect(() => {
    // 只发布运行中的服务端 Shell ID；连接配置 ID 和本机进程 ID 不能用于 AI 工具绑定。
    onConnection({ status, profile: active ? lastProfile : undefined, mode,
      sessionId: status === "running" ? current.current?.sessionId : undefined,
      base: current.current?.base });
  }, [status, active, lastProfile, mode, onConnection]);

  useEffect(() => {
    if (status === "idle" && lastProfile && (lastSource !== source || !profile || lastProfile.id !== profile.id
      || lastProfile.host !== profile.host || lastProfile.port !== profile.port
      || lastProfile.username !== profile.username)) {
      terminal.current?.reset();
      setLastProfile(undefined);
    }
  }, [status, lastProfile, lastSource, profile, source]);

  useEffect(() => {
    const host = surface.current;
    if (!host) return;
    const term = new Terminal({
      fontFamily: "'Cascadia Code', Consolas, 'Courier New', monospace",
      fontSize: 13,
      lineHeight: 1.25,
      cursorBlink: true,
      disableStdin: true,
      scrollback: 3000,
      theme,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    terminal.current = term;
    const observer = new ResizeObserver(() => {
      if (!host.clientWidth || !host.clientHeight) return;
      const { cols, rows } = term;
      fit.fit();
      if (term.cols !== cols || term.rows !== rows) {
        current.current?.resize?.({ cols: term.cols, rows: term.rows });
      }
    });
    observer.observe(host);
    const input = term.onData((data) => {
      const session = current.current;
      if (!session?.write || !inputEnabled.current) return;
      if (session.mode === "server" && session.queued + data.length > 65_536) {
        setError("本次输入未发送。粘贴内容过大，或前一批输入尚未送达。");
        return;
      }
      // 串行发送键盘数据，防止快速输入或粘贴时字符乱序。
      session.queued += data.length;
      session.writes = session.writes.then(async () => {
        if (current.current !== session || !inputEnabled.current) return;
        await session.write?.(data);
      }).catch((cause) => {
        if (current.current !== session || !inputEnabled.current) return;
        if (session.mode === "server") {
          // 写失败时远端可能已收到部分输入，不自动重发，也不继续发送队列里的后续按键。
          inputEnabled.current = false;
          term.options.disableStdin = true;
          setError("输入已暂停，请关闭终端后重新打开。" + errorMessage(cause));
        } else setError("终端输入发送失败。");
      }).finally(() => { session.queued -= data.length; });
    });
    function release(keepalive = false) {
      const session = current.current;
      current.current = null;
      inputEnabled.current = false;
      void session?.close?.(keepalive).catch(() => {});
    }
    function pageHide() {
      if (current.current?.mode !== "server") return;
      release(true);
      term.options.disableStdin = true;
      term.writeln("\r\n\x1b[90m[终端已关闭]\x1b[0m");
      setStatus("idle");
    }
    window.addEventListener("pagehide", pageHide);
    return () => {
      window.removeEventListener("pagehide", pageHide);
      release();
      observer.disconnect();
      input.dispose();
      term.dispose();
      terminal.current = null;
    };
  }, []);

  useEffect(() => {
    // Update the live xterm instance so a theme switch keeps the PTY and scrollback.
    if (terminal.current) terminal.current.options.theme = theme;
  }, [theme]);

  async function connect() {
    const term = terminal.current;
    if (!canOpen || !profile || !term || current.current) return;
    const session: Transport = { mode: server ? "server" : "local", writes: Promise.resolve(), queued: 0 };
    current.current = session;
    setLastProfile(profile);
    setLastSource(source);
    setStatus("connecting");
    setError("");
    term.reset();
    function finish(message: string) {
      if (current.current !== session || !term) return;
      current.current = null;
      inputEnabled.current = false;
      term.options.disableStdin = true;
      setStatus("idle");
      term.writeln("\r\n\x1b[90m[" + message + "]\x1b[0m");
    }
    try {
      if (server) {
        const { base } = server;
        await server.ensureConnected();
        if (current.current !== session) return;
        const size = { cols: term.cols, rows: term.rows };
        const { sessionId, initialOutput } = await openTerminal(base, profile.id, size);
        if (current.current !== session) {
          void closeTerminal(base, sessionId, true).catch(() => {});
          return;
        }
        // 会话绑定到打开时的配置和服务地址，切换侧栏选中项不会改写命令去向。
        const remote = remoteTerminal(base, sessionId, {
          output: (text) => { if (current.current === session) term.write(text); },
          ended: (cause) => {
            if (current.current !== session) return;
            if (cause) setError("终端输出读取失败。" + errorMessage(cause));
            finish(cause ? "终端已停止" : "终端会话已结束");
            // Shell 退出不代表 SSH 断开；由后端确认连接状态。
            server.refresh();
          },
          resizeFailed: (cause) => {
            if (current.current === session) setError("窗口大小同步失败。" + errorMessage(cause));
          },
        });
        Object.assign(session, remote, { sessionId, base });
        term.write(initialOutput);
        void remote.start();
        if (term.cols !== size.cols || term.rows !== size.rows) remote.resize({ cols: term.cols, rows: term.rows });
      } else {
        const id = crypto.randomUUID();
        const channel = new Channel<StreamEvent>();
        channel.onmessage = (event) => {
          if (current.current !== session) return;
          if (event.kind === "output") term.write(Uint8Array.from(event.bytes));
          else finish("SSH 已结束" + (event.code === null ? "" : " · 退出码 " + event.code));
        };
        session.close = () => invoke("ssh_disconnect", { id });
        session.write = (data) => invoke("ssh_write", { id, data });
        const size = { cols: term.cols, rows: term.rows };
        const { host, username, port } = profile;
        await invoke("ssh_connect", { id, host, username, port, ...size, onEvent: channel });
        if (current.current !== session) return;
        session.resize = (next) => { void invoke("ssh_resize", { id, ...next }).catch(() => {}); };
        if (size.cols !== term.cols || size.rows !== term.rows) session.resize({ cols: term.cols, rows: term.rows });
      }
      inputEnabled.current = true;
      term.options.disableStdin = false;
      setStatus("running");
      term.focus();
    } catch (cause) {
      if (current.current !== session) return;
      current.current = null;
      setLastProfile(undefined);
      setStatus("idle");
      setError(server ? errorMessage(cause) : typeof cause === "string" ? cause : "无法启动 SSH 进程。");
      server?.refresh();
    }
  }

  async function disconnect() {
    const session = current.current;
    if (!session?.close || status !== "running") return;
    inputEnabled.current = false;
    if (terminal.current) terminal.current.options.disableStdin = true;
    setStatus("closing");
    try {
      await session.close();
      if (session.mode === "server" && current.current === session) terminal.current?.writeln("\r\n\x1b[90m[终端已关闭]\x1b[0m");
    } catch (cause) {
      if (current.current !== session) return;
      if (session.mode === "local") {
        inputEnabled.current = true;
        if (terminal.current) terminal.current.options.disableStdin = false;
        setStatus("running");
        setError("停止 SSH 进程失败。");
      } else setError("未能确认服务端终端已关闭。" + errorMessage(cause));
    } finally {
      if (session.mode === "server" && current.current === session) {
        current.current = null;
        setStatus("idle");
      }
    }
  }

  return (
    <section id="terminal-panel" class="terminal-pane" aria-label="SSH 终端" hidden={hidden}>
      <header class="terminal-tabs">
        <span class="selected-tab"><SquareTerminal size={16} /> <span>{mode === "server" ? "服务端终端" : "本机终端"}</span></span>
        <span class="terminal-tab-label">{target?.name ?? "本地工作区"}</span>
        <div class="heading-tools">
          <button class="icon-button" title="清屏" aria-label="清屏" disabled={!lastProfile} onClick={() => terminal.current?.clear()}><Trash2 size={16} /></button>
          {active
            ? <button type="button" class="compact-button" onClick={() => void disconnect()} disabled={status !== "running"}>
              {status === "running" ? <Unplug size={15} /> : <LoaderCircle size={15} class="spin" />}
              {status === "closing" ? "关闭中…" : status === "connecting" ? "启动中…" : mode === "server" ? "关闭终端" : "断开"}
            </button>
            : <button type="button" class="compact-button" title={!server && !desktop ? "本机 SSH 需要桌面客户端" : undefined}
              disabled={!canOpen} onClick={() => void connect()}><Plug size={15} /> {server ? "打开终端" : "连接"}</button>}
        </div>
      </header>
      <div class="terminal-subbar">
        <span class="terminal-location">
          <CircleDot size={13} class={status === "running" ? "accent" : ""} />
          {target ? <code>{target.username}@{target.host}:{target.port}</code> : "未选择服务器"}
        </span>
        <span class="text-muted protocol">SSH</span>
      </div>
      <div class="terminal-body">
        <div class={`xterm-surface ${!lastProfile && !active ? "terminal-hidden" : ""}`} ref={surface} aria-label="SSH 命令输入与输出" />
        {!lastProfile && !active && (
          <div class="terminal-empty">
            <div class="terminal-art" aria-hidden="true">
              <div class="terminal-art-window">
                <div class="terminal-art-bar"><i /><i /><i /><span>SSH</span></div>
                <div class="terminal-art-prompt"><TerminalIcon size={24} strokeWidth={1.7} /><span /></div>
              </div>
            </div>
            <h1>{profile ? profile.name : "远程终端"}</h1>
            <p>{server?.connected ? "SSH 已连接 · 终端未打开" : server || desktop ? "SSH 未连接" : "SSH 未连接 · 网页预览"}</p>
            {profile ? (
              <button class="primary-button" onClick={() => void connect()} disabled={!canOpen}>
                <Plug size={16} /> {server ? server.connected ? "进入终端" : "连接并打开" : "连接服务器"}
              </button>
            ) : (
              <button class="primary-button" onClick={onAdd}>添加服务器 <ArrowRight size={16} /></button>
            )}
          </div>
        )}
        {error && <div class="terminal-error" role="alert">{error}<button onClick={() => setError("")}>关闭</button></div>}
      </div>
    </section>
  );
}
