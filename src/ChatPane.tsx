import { Bot, ChevronDown, LoaderCircle, MessageSquarePlus, RefreshCw, Send, Settings2, Sparkles, Square, Timer, User } from "lucide-preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { createSession, loadAgents, sendChat, type Agent } from "./agent";
import type { TerminalConnection } from "./TerminalPane";

type Message = { id: string; role: "assistant" | "user"; label: string; time: string; text: string };
type Props = { hidden: boolean; base: string; connection: TerminalConnection; onSettings: () => void };
const clock = () => new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
const examples = ["如何检查 Linux 磁盘空间？", "SSH 连接超时怎么排查？"];
const phaseLabel = { session: "建立聊天会话", waiting: "等待智能体回复", receiving: "接收回复中",
  tool_call: "工具处理中", tool_result: "已收到工具结果" } as const;
type Phase = keyof typeof phaseLabel;

export function ChatPane({ hidden, base, connection, onSettings }: Props) {
  // 保持打开时的服务地址和真实终端一致，不能将旧服务的会话传到新服务。
  const terminalSessionId = connection.status === "running" && connection.mode === "server" && connection.base === base
    ? connection.sessionId : undefined;
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentId, setAgentId] = useState("");
  const [status, setStatus] = useState<"loading" | "ready" | "offline">("loading");
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>("waiting");
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const flight = useRef<AbortController | null>(null);
  const started = useRef(0);
  const session = useRef<string | null>(null);
  const previousAgent = useRef("");
  const user = useRef("");
  const scroll = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const selected = agents.find((agent) => agent.agentId === agentId);

  function clearConversation() {
    flight.current?.abort();
    flight.current = null;
    session.current = null;
    // huassh-server 按 userId 复用会话；新建或切换时也要换对话身份。
    user.current = "";
    setBusy(false);
    setMessages([]);
    setDraft("");
    setError("");
  }

  useEffect(() => {
    clearConversation();
    setAgents([]);
    setAgentId("");
  }, [base]);

  useLayoutEffect(() => {
    // 终端关闭或重连后换聊天上下文，防止旧服务器的对话继续用于新终端。
    clearConversation();
  }, [terminalSessionId]);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => { controller.abort(); setStatus("offline"); }, 6000);
    setStatus("loading");
    loadAgents(base, controller.signal).then((list) => {
      if (controller.signal.aborted) return;
      setAgents(list);
      setAgentId((current) => {
        if (list.some((agent) => agent.agentId === current)) return current;
        return list.find((agent) => /聊天|通用|chat/i.test(agent.agentName))?.agentId ?? list[0]?.agentId ?? "";
      });
      setStatus("ready");
    }).catch(() => {
      if (!controller.signal.aborted) setStatus("offline");
    }).finally(() => window.clearTimeout(timeout));
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, [base, revision]);

  useLayoutEffect(() => {
    // Reset synchronously before the new agent's composer can accept a draft.
    if (previousAgent.current && previousAgent.current !== agentId) clearConversation();
    previousAgent.current = agentId;
  }, [agentId]);

  useEffect(() => () => { flight.current?.abort(); }, []);
  useEffect(() => {
    if (!busy) return;
    const ticker = window.setInterval(() => setElapsed(Math.floor((performance.now() - started.current) / 1000)), 1000);
    return () => window.clearInterval(ticker);
  }, [busy]);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [messages, busy, error, hidden]);

  async function submit() {
    const text = draft.trim();
    if (!text || !selected || status !== "ready" || flight.current) return;
    const controller = new AbortController();
    flight.current = controller;
    user.current ||= `huassh-${crypto.randomUUID()}`;
    const context = { agentId: selected.agentId, userId: user.current };
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 180_000);
    const replyMessage = { id: crypto.randomUUID(), role: "assistant" as const, label: selected.agentName, time: clock() };
    started.current = performance.now();
    setElapsed(0);
    setPhase(session.current ? "waiting" : "session");
    setBusy(true);
    setError("");
    setDraft("");
    setMessages((items) => [...items, { id: crypto.randomUUID(), role: "user", label: "你", time: clock(), text }]);
    function renderReply(content: string) {
      if (flight.current !== controller || !content) return;
      setMessages((items) => items.some((item) => item.id === replyMessage.id)
        ? items.map((item) => item.id === replyMessage.id ? { ...item, text: content } : item)
        : [...items, { ...replyMessage, text: content }]);
    }
    try {
      const id = session.current ?? await createSession(base, context, controller.signal);
      if (flight.current !== controller) return;
      session.current = id;
      setPhase("waiting");
      const reply = await sendChat(base, { ...context, sessionId: id, message: text, terminalSessionId }, controller.signal, (event) => {
        if (flight.current !== controller || controller.signal.aborted) return;
        if (event.kind === "text") {
          setPhase("receiving");
          renderReply(event.text);
        } else setPhase(event.kind);
      });
      controller.signal.throwIfAborted();
      renderReply(reply);
    } catch (cause) {
      if (flight.current !== controller) return;
      // 请求可能已经到达后端；不自动重发，也不再复用可能仍在执行的会话。
      session.current = null;
      user.current = "";
      if (timedOut) setError("等待超时。服务端可能仍在处理。");
      else if (controller.signal.aborted) setError("已停止等待。");
      else if (cause instanceof TypeError) setError("无法连接智能体服务。");
      else if (cause instanceof SyntaxError) setError("智能体响应不是有效的 JSON。");
      else setError(cause instanceof Error ? cause.message : "智能体请求失败。");
    } finally {
      window.clearTimeout(timeout);
      if (flight.current === controller) {
        flight.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <aside id="right-sidebar" class="chat-pane" aria-label="AI 对话" hidden={hidden}>
      <header class="pane-heading">
        <span class="pane-title"><Sparkles size={17} class="accent" /> AI 助手</span>
        <div class="heading-tools">
          <button class="icon-button" title="新建对话" aria-label="新建对话" onClick={() => { clearConversation(); input.current?.focus(); }}>
            <MessageSquarePlus size={17} />
          </button>
          <button class="icon-button" title="智能体服务设置" aria-label="智能体服务设置" onClick={onSettings}><Settings2 size={16} /></button>
        </div>
      </header>
      <div ref={scroll} class="chat-transcript" role="log" aria-label="对话消息">
        {messages.length === 0 && (
          <div class="chat-empty">
            <span class="empty-icon"><Sparkles size={25} /></span>
            <h2>新对话</h2>
            <div class="examples">
              {examples.map((text) => <button type="button" key={text} onClick={() => { setDraft(text); input.current?.focus(); }}>{text}</button>)}
            </div>
          </div>
        )}
        {messages.map((message) => (
          <article key={message.id} class={`message message-${message.role}`}>
            <div class="message-meta">{message.role === "user" ? <User size={13} /> : <Bot size={14} />}
              <strong>{message.label}</strong><time>{message.time}</time>
            </div>
            <div class="message-text">{message.text}</div>
          </article>
        ))}
        {busy && <div class="chat-wait" role="status">
          <LoaderCircle size={14} class="spin" /> <span>{phaseLabel[phase]}</span>
          <span class="chat-elapsed" aria-label={"已等待 " + elapsed + " 秒"}><Timer size={13} />{elapsed} 秒</span>
        </div>}
        {error && <p class="chat-error" role="alert">{error}</p>}
      </div>
      <div class="composer-wrap">
        <div class="chat-connection" title={terminalSessionId ? connection.profile?.name : undefined}>
          <span class={`status-dot ${terminalSessionId ? "online" : ""}`} />
          {terminalSessionId ? `已连接终端 · ${connection.profile?.name ?? "SSH"}` : "未绑定服务端终端"}
        </div>
        <form class="composer" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <textarea ref={input} value={draft} aria-label="AI 对话输入" maxLength={4000} rows={3}
            placeholder="输入消息…" onInput={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.isComposing) {
                event.preventDefault();
                void submit();
              }
            }} />
          <div class="composer-toolbar">
            <span class="text-muted">{draft.length} / 4000</span>
            {busy
              ? <button type="button" class="send-button stop-button" title="停止等待" aria-label="停止等待" onClick={() => flight.current?.abort()}><Square size={14} /></button>
              : <button type="submit" class="send-button" title="发送消息" aria-label="发送消息" disabled={!draft.trim() || !selected || status !== "ready"}><Send size={16} /></button>}
          </div>
        </form>
        <div class="agent-strip">
          <div class="agent-picker">
            <Bot size={15} />
            <select aria-label="选择智能体" value={agentId} disabled={busy || status !== "ready" || !agents.length}
              onChange={(event) => {
                const next = event.currentTarget.value;
                if (next !== agentId && !flight.current) setAgentId(next);
              }}>
              {!agents.length && <option value="">{status === "loading" ? "正在连接…" : status === "offline" ? "尚未连接" : "没有可用智能体"}</option>}
              {agents.map((agent) => <option key={agent.agentId} value={agent.agentId}>{agent.agentName}</option>)}
            </select>
            <ChevronDown size={13} class="select-chevron" />
          </div>
          <button class="icon-button" title="刷新智能体" aria-label="刷新智能体" disabled={busy || status === "loading"} onClick={() => setRevision((value) => value + 1)}>
            {status === "loading" ? <LoaderCircle size={15} class="spin" /> : <RefreshCw size={15} />}
          </button>
          <div class="chat-connection"><span class={`status-dot ${status === "ready" ? "online" : ""}`} />
            {status === "ready" ? "服务可用" : status === "loading" ? "正在连接" : "服务未连接"}
          </div>
        </div>
      </div>
    </aside>
  );
}
