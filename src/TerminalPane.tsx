import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { SquareTerminal, Trash2, X } from "lucide-preact";
import type { Ref } from "preact";
import { useEffect, useImperativeHandle, useRef, useState } from "preact/hooks";
import { openTerminal, closeTerminal, type TerminalSize } from "./api/sshTerminal";
import { errorMessage } from "./connectionStore";
import { remoteTerminal } from "./remoteTerminal";
import { forgetTerminal, rememberTerminal } from "./terminalRestore";
import type { SshProfile } from "./workspace";

type StreamEvent = { kind: "output"; bytes: number[] } | { kind: "closed"; code: number | null };
export type TerminalStatus = "idle" | "connecting" | "running" | "closing";
type Mode = "server" | "local";
export type TerminalConnection = { status: TerminalStatus; profile?: SshProfile; mode?: Mode; sessionId?: string; base?: string;
  inputPending?: boolean; commandRevision?: number };
export type TerminalServer = { base: string; ensureConnected: () => Promise<void>; refresh: () => void };
export type TerminalController = {
  toggle: (profile: SshProfile, server?: TerminalServer) => Promise<void>;
  open: (profile: SshProfile, server: TerminalServer) => Promise<void>;
  close: (profileId: string, serverBase?: string) => Promise<boolean>;
};
type Transport = {
  mode: Mode;
  profileId: string;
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
  server?: { base: string; connected: boolean };
  controller: Ref<TerminalController>;
  theme: ITheme;
  onConnection: (connection: TerminalConnection) => void;
  onOpen: () => void;
  opening: boolean;
};

export function TerminalPane({ hidden, profile, server, controller, theme, onConnection, onOpen, opening }: Props) {
  const surface = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const current = useRef<Transport | null>(null);
  const inputEnabled = useRef(false);
  const [status, setStatus] = useState<TerminalStatus>("idle");
  const [lastProfile, setLastProfile] = useState<SshProfile>();
  const [lastSource, setLastSource] = useState<string>();
  const [error, setError] = useState("");
  const [inputPending, setInputPending] = useState(false);
  const [commandRevision, setCommandRevision] = useState(0);
  const awaitingPrompt = useRef(false);
  const outputTail = useRef("");
  const desktop = isTauri();
  const active = status !== "idle";
  const target = active ? lastProfile : profile;
  const source = server ? server.base : "local";
  const mode = active ? current.current?.mode : server ? "server" : "local";

  useImperativeHandle(controller, () => ({
    async open(requested, requestedServer) {
      const session = current.current;
      // “打开”是幂等动作；重复点击不能把已经打开的 Shell 反向关闭。
      if (session?.mode === "server" && session.profileId === requested.id && session.base === requestedServer.base) return;
      if (session && !await disconnect()) return;
      await connect(requested, requestedServer);
    },
    async close(profileId, serverBase) {
      const session = current.current;
      // 断开非当前服务器时，不得误关正在操作的另一台服务器的 Shell。
      if (!session || session.profileId !== profileId || session.base !== serverBase
        || session.mode !== (serverBase ? "server" : "local")) return true;
      return disconnect();
    },
    async toggle(requested, requestedServer) {
      const session = current.current;
      const sameTarget = session?.profileId === requested.id
        && session.mode === (requestedServer ? "server" : "local") && session.base === requestedServer?.base;
      // 行按钮携带自己的目标快照；切换服务器必须先关闭旧 Shell，不能只改选中项后复用旧会话。
      if (session && !(await disconnect())) return;
      if (!sameTarget) await connect(requested, requestedServer);
    },
  }));

  useEffect(() => {
    // 只发布运行中的服务端 Shell ID；连接配置 ID 和本机进程 ID 不能用于 AI 工具绑定。
    onConnection({ status, profile: active ? lastProfile : undefined, mode,
      sessionId: status === "running" ? current.current?.sessionId : undefined,
      base: current.current?.base, inputPending, commandRevision });
  }, [status, active, lastProfile, mode, onConnection, inputPending, commandRevision]);

  function presentOutput(text: string) {
    terminal.current?.write(text);
    outputTail.current = (outputTail.current + text).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").slice(-512);
    if (awaitingPrompt.current && /(?:^|[\r\n])[^\r\n]{0,200}[#$>%❯] ?$/.test(outputTail.current)) {
      awaitingPrompt.current = false;
      setInputPending(false);
      setCommandRevision((value) => value + 1);
    }
  }

  useEffect(() => {
    // 旧终端的 idle effect 可能晚于新连接执行；用实时引用保护新目标，不清掉刚建立的 B 会话标签。
    if (status === "idle" && !current.current && lastProfile && (lastSource !== source || !profile || lastProfile.id !== profile.id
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
      setInputPending(true);
      if (/[\r\n\x03\x04]/.test(data)) awaitingPrompt.current = true;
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

  async function connect(profile: SshProfile, server?: TerminalServer) {
    const term = terminal.current;
    if ((!server && !desktop) || !term || current.current) return;
    const session: Transport = { mode: server ? "server" : "local", profileId: profile.id,
      base: server?.base, writes: Promise.resolve(), queued: 0 };
    current.current = session;
    setLastProfile(profile);
    setLastSource(server?.base ?? "local");
    setStatus("connecting");
    setError("");
    setInputPending(false);
    awaitingPrompt.current = false;
    outputTail.current = "";
    term.reset();
    function finish(message: string) {
      if (current.current !== session || !term) return;
      current.current = null;
      if (server) forgetTerminal({ base: server.base, profileId: profile.id });
      inputEnabled.current = false;
      term.options.disableStdin = true;
      setStatus("idle");
      setInputPending(false);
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
          output: (text) => { if (current.current === session) presentOutput(text); },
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
        rememberTerminal({ base, profileId: profile.id });
        presentOutput(initialOutput);
        void remote.start();
        if (term.cols !== size.cols || term.rows !== size.rows) remote.resize({ cols: term.cols, rows: term.rows });
      } else {
        const id = crypto.randomUUID();
        const channel = new Channel<StreamEvent>();
        const localDecoder = new TextDecoder();
        channel.onmessage = (event) => {
          if (current.current !== session) return;
          if (event.kind === "output") presentOutput(localDecoder.decode(Uint8Array.from(event.bytes), { stream: true }));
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
      if (server) forgetTerminal({ base: server.base, profileId: profile.id });
      setLastProfile(undefined);
      setStatus("idle");
      setError(server ? errorMessage(cause) : typeof cause === "string" ? cause : "无法启动 SSH 进程。");
      server?.refresh();
    }
  }

  async function disconnect() {
    const session = current.current;
    if (!session?.close || status !== "running") return false;
    if (session.mode === "server" && session.base) forgetTerminal({ base: session.base, profileId: session.profileId });
    inputEnabled.current = false;
    if (terminal.current) terminal.current.options.disableStdin = true;
    setStatus("closing");
    try {
      await session.close();
      if (current.current === session) {
        current.current = null;
        setStatus("idle");
        setInputPending(false);
        terminal.current?.writeln("\r\n\x1b[90m[终端已关闭]\x1b[0m");
      }
      return true;
    } catch (cause) {
      if (current.current !== session) return false;
      if (session.mode === "local") {
        inputEnabled.current = true;
        if (terminal.current) terminal.current.options.disableStdin = false;
        setStatus("running");
        setError("停止 SSH 进程失败。");
      } else setError("未能确认服务端终端已关闭。" + errorMessage(cause));
      // 关闭未确认时不接着打开另一台，避免用户以为已经完成切换。
      return false;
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
        <span class="selected-tab"><SquareTerminal size={16} /><span class="terminal-tab-label">{target?.name ?? "终端"}</span></span>
        <span class="terminal-location">{target && <code title={`${target.username}@${target.host}:${target.port}`}>{target.username}@{target.host}:{target.port}</code>}</span>
        <div class="heading-tools">
          {lastProfile && !active && server?.connected && <button class="icon-button" type="button" title="打开终端" aria-label="打开终端"
            disabled={opening} onClick={onOpen}><SquareTerminal size={16} /></button>}
          <button class="icon-button" title="清屏" aria-label="清屏" disabled={!lastProfile} onClick={() => terminal.current?.clear()}><Trash2 size={16} /></button>
        </div>
      </header>
      <div class="terminal-body">
        <div class={`xterm-surface ${!lastProfile && !active ? "terminal-hidden" : ""}`} ref={surface} aria-label="SSH 命令输入与输出" />
        {!lastProfile && !active && (
          <div class="terminal-empty">
            <SquareTerminal size={38} strokeWidth={1.35} class="terminal-empty-symbol" aria-hidden="true" />
            <h2>{profile ? profile.name : "未选择服务器"}</h2>
            <p>{server?.connected ? "终端未打开" : server || desktop ? "SSH 未连接" : "本机 SSH 需要桌面客户端"}</p>
            {server?.connected && <button class="compact-button" type="button" disabled={opening} onClick={onOpen}><SquareTerminal size={16} />打开终端</button>}
          </div>
        )}
        {error && <div class="terminal-error" role="alert">{error}<button class="icon-button" title="关闭提示" aria-label="关闭提示" onClick={() => setError("")}><X size={15} /></button></div>}
      </div>
    </section>
  );
}
