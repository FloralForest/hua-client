import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { ArrowRight, CircleDot, LoaderCircle, Plug, SquareTerminal, Terminal as TerminalIcon, Trash2, Unplug } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { SshProfile } from "./workspace";

type StreamEvent = { kind: "output"; bytes: number[] } | { kind: "closed"; code: number | null };
export type TerminalStatus = "idle" | "connecting" | "running" | "closing";
export type TerminalConnection = { status: TerminalStatus; profile?: SshProfile };
type Props = {
  hidden: boolean;
  profile: SshProfile | undefined;
  theme: ITheme;
  onAdd: () => void;
  onConnection: (connection: TerminalConnection) => void;
};

export function TerminalPane({ hidden, profile, theme, onAdd, onConnection }: Props) {
  const surface = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const current = useRef<{ id: string; channel: Channel<StreamEvent> } | null>(null);
  const writes = useRef<Promise<void>>(Promise.resolve());
  const inputEnabled = useRef(false);
  const [status, setStatus] = useState<TerminalStatus>("idle");
  const [lastProfile, setLastProfile] = useState<SshProfile>();
  const [error, setError] = useState("");
  const desktop = isTauri();
  const active = status !== "idle";
  const target = active ? lastProfile : profile;

  useEffect(() => { onConnection({ status, profile: active ? lastProfile : undefined }); }, [status, active, lastProfile, onConnection]);

  useEffect(() => {
    if (status === "idle" && lastProfile && (!profile || lastProfile.id !== profile.id
      || lastProfile.host !== profile.host || lastProfile.port !== profile.port
      || lastProfile.username !== profile.username)) {
      terminal.current?.reset();
      setLastProfile(undefined);
    }
  }, [status, lastProfile, profile]);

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
      const id = current.current?.id;
      if (!host.clientWidth || !host.clientHeight) return;
      const { cols, rows } = term;
      fit.fit();
      if (id && inputEnabled.current && (term.cols !== cols || term.rows !== rows)) {
        void invoke("ssh_resize", { id, cols: term.cols, rows: term.rows }).catch(() => {});
      }
    });
    observer.observe(host);
    const input = term.onData((data) => {
      const id = current.current?.id;
      if (!id || !inputEnabled.current) return;
      // 串行发送键盘数据，防止快速输入或粘贴时字符乱序。
      writes.current = writes.current.then(async () => {
        if (current.current?.id !== id || !inputEnabled.current) return;
        await invoke("ssh_write", { id, data });
      }).catch(() => { if (current.current?.id === id && inputEnabled.current) setError("终端输入发送失败。"); });
    });
    return () => {
      const id = current.current?.id;
      current.current = null;
      inputEnabled.current = false;
      if (id) void invoke("ssh_disconnect", { id }).catch(() => {});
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
    if (!desktop || !profile || !term || current.current) return;
    const id = crypto.randomUUID();
    const channel = new Channel<StreamEvent>();
    current.current = { id, channel };
    setLastProfile(profile);
    setStatus("connecting");
    setError("");
    term.reset();
    channel.onmessage = (event) => {
      if (current.current?.id !== id) return;
      if (event.kind === "output") {
        term.write(Uint8Array.from(event.bytes));
      } else {
        current.current = null;
        inputEnabled.current = false;
        term.options.disableStdin = true;
        setStatus("idle");
        term.writeln(`\r\n\x1b[90m[SSH 已结束${event.code === null ? "" : ` · 退出码 ${event.code}`}]\x1b[0m`);
      }
    };
    try {
      const { host, username, port } = profile;
      await invoke("ssh_connect", { id, host, username, port, cols: term.cols, rows: term.rows, onEvent: channel });
      if (current.current?.id !== id) return;
      inputEnabled.current = true;
      term.options.disableStdin = false;
      setStatus("running");
      term.focus();
    } catch (cause) {
      if (current.current?.id !== id) return;
      current.current = null;
      setLastProfile(undefined);
      setStatus("idle");
      setError(typeof cause === "string" ? cause : "无法启动 SSH 进程。");
    }
  }

  async function disconnect() {
    const id = current.current?.id;
    if (!id || status !== "running") return;
    inputEnabled.current = false;
    if (terminal.current) terminal.current.options.disableStdin = true;
    setStatus("closing");
    try {
      await invoke("ssh_disconnect", { id });
    } catch {
      if (current.current?.id !== id) return;
      inputEnabled.current = true;
      if (terminal.current) terminal.current.options.disableStdin = false;
      setStatus("running");
      setError("停止 SSH 进程失败。");
    }
  }

  return (
    <section id="terminal-panel" class="terminal-pane" aria-label="SSH 终端" hidden={hidden}>
      <header class="terminal-tabs">
        <span class="selected-tab"><SquareTerminal size={16} /> <span>本机终端</span></span>
        <span class="terminal-tab-label">{target?.name ?? "本地工作区"}</span>
        <div class="heading-tools">
          <button class="icon-button" title="清屏" aria-label="清屏" disabled={!lastProfile} onClick={() => terminal.current?.clear()}><Trash2 size={16} /></button>
          {active
            ? <button type="button" class="compact-button" onClick={() => void disconnect()} disabled={status !== "running"}>
              {status === "running" ? <Unplug size={15} /> : <LoaderCircle size={15} class="spin" />}
              {status === "closing" ? "断开中…" : status === "connecting" ? "启动中…" : "断开"}
            </button>
            : <button type="button" class="compact-button" title={!desktop ? "浏览器预览不提供 SSH" : undefined}
              disabled={!desktop || !profile} onClick={() => void connect()}><Plug size={15} /> 连接</button>}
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
            <p>{desktop ? "SSH 未连接" : "SSH 未连接 · 网页预览"}</p>
            {profile ? (
              <button class="primary-button" onClick={() => void connect()} disabled={!desktop}>
                <Plug size={16} /> 连接服务器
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
