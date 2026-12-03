import { Bot, Check, CheckCircle2, ChevronDown, ChevronRight, Copy, GitFork, LoaderCircle, MessageSquarePlus, RefreshCw, Send, Sparkles, Square, Timer, User, Wrench, XCircle } from "lucide-preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { lazy, Suspense } from "preact/compat";
import { createSession, loadAgents, sendChat, type Agent, type ToolUpdate } from "./agent";
import { isRecord } from "./api/request";
import type { TerminalConnection } from "./TerminalPane";

type Message = { id: string; role: "assistant" | "user"; label: string; time: string; text: string;
  tools?: ToolUpdate[]; steps?: number; duration?: number };
type Props = { hidden: boolean; base: string; connection: TerminalConnection; blocked?: boolean;
  onBusy: (busy: boolean) => void; onComplete: () => void };
const clock = () => new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
const MessageBody = lazy(() => import("./MessageBody").then((module) => ({ default: module.MessageBody })));
const examples = ["如何检查 Linux 磁盘空间？", "SSH 连接超时怎么排查？"];
const phaseLabel = { session: "建立聊天会话", waiting: "等待智能体回复", receiving: "接收回复中",
  tool_call: "工具处理中", tool_result: "已收到工具结果", thinking: "分析请求", responding: "生成回复中" } as const;
type Phase = keyof typeof phaseLabel;

export function ChatPane({ hidden, base, connection, blocked, onBusy, onComplete }: Props) {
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
  const [agentError, setAgentError] = useState("");
  const flight = useRef<AbortController | null>(null);
  const started = useRef(0);
  const session = useRef<string | null>(null);
  const previousAgent = useRef("");
  const user = useRef("");
  const scroll = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const selected = agents.find((agent) => agent.agentId === agentId);

  useEffect(() => { onBusy(busy); }, [busy, onBusy]);
  useEffect(() => () => onBusy(false), [onBusy]);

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
    const timeout = window.setTimeout(() => {
      controller.abort();
      setStatus("offline");
      setAgentError("智能体列表加载超时，请重试或检查后端日志。");
    }, 6000);
    setStatus("loading");
    setAgentError("");
    loadAgents(base, controller.signal).then((list) => {
      if (controller.signal.aborted) return;
      setAgents(list);
      setAgentId((current) => {
        if (list.some((agent) => agent.agentId === current)) return current;
        return list.find((agent) => /ssh|运维/i.test(agent.agentName))?.agentId
          ?? list.find((agent) => /聊天|通用|chat/i.test(agent.agentName))?.agentId ?? list[0]?.agentId ?? "";
      });
      setStatus("ready");
      if (!list.length) setAgentError("后端没有返回可用智能体，请检查智能体配置。");
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setStatus("offline");
        setAgentError("智能体列表加载失败：" + (cause instanceof Error ? cause.message : "请检查后端服务。"));
      }
    }).finally(() => window.clearTimeout(timeout));
    return () => { window.clearTimeout(timeout); controller.abort(); };
    // 终端连通后重新查询一次列表，恢复前端先启动的场景；不会自动重发任何聊天请求。
  }, [base, revision, terminalSessionId]);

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
    if (!text || !selected || status !== "ready" || flight.current || blocked) return;
    const controller = new AbortController();
    flight.current = controller;
    user.current ||= `huassh-${crypto.randomUUID()}`;
    const context = { agentId: selected.agentId, userId: user.current };
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 630_000);
    const replyMessage = { id: crypto.randomUUID(), role: "assistant" as const, label: selected.agentName, time: clock() };
    started.current = performance.now();
    setElapsed(0);
    setPhase(session.current ? "waiting" : "session");
    setBusy(true);
    setError("");
    setDraft("");
    setMessages((items) => [...items, { id: crypto.randomUUID(), role: "user", label: "你", time: clock(), text }]);
    function updateReply(update: (message: Message) => Message) {
      if (flight.current !== controller) return;
      setMessages((items) => items.some((item) => item.id === replyMessage.id)
        ? items.map((item) => item.id === replyMessage.id ? update(item) : item)
        : [...items, update({ ...replyMessage, text: "", tools: [] })]);
    }
    function renderReply(content: string) {
      if (flight.current !== controller || !content) return;
      updateReply((item) => ({ ...item, text: content }));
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
        } else if (event.kind === "tool_call" || event.kind === "tool_result") {
          setPhase(event.kind);
          // 同一个 callId 原地更新，不能把重复投递或子 Agent 回流事件当成新工具。
          updateReply((item) => {
            const tools = [...(item.tools ?? [])];
            const index = tools.findIndex((tool) => tool.id === event.tool.id);
            if (index < 0) tools.push(event.tool);
            else tools[index] = { ...tools[index], ...event.tool, args: event.tool.args ?? tools[index].args };
            return { ...item, tools };
          });
        } else if (event.kind === "status") {
          setPhase(event.stage === "responding" ? "responding" : event.stage === "tool_running" ? "tool_call" : "thinking");
        } else if (event.kind === "round_end") {
          updateReply((item) => ({ ...item, steps: event.step }));
          setPhase(event.continuing ? "thinking" : "responding");
        } else if (event.kind === "done") {
          updateReply((item) => ({ ...item, steps: event.steps || item.steps,
            duration: (performance.now() - started.current) / 1000 }));
        }
      });
      controller.signal.throwIfAborted();
      renderReply(reply);
      onComplete();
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
        // 停止等待不等于后端已取消执行，未收到结果的工具不能标记为成功。
        setMessages((items) => items.map((item) => item.id === replyMessage.id ? { ...item,
          tools: item.tools?.map((tool) => tool.status === "running" ? { ...tool, status: "unknown" } : tool) } : item));
        flight.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <section id="chat-content" class="chat-pane" aria-label="AI 对话" hidden={hidden}>
      <header class="pane-heading chat-heading">
        <div class="agent-picker">
          <Bot size={15} />
          <select aria-label="选择智能体" value={agentId} disabled={busy || status !== "ready" || !agents.length}
            onChange={(event) => { if (!flight.current) setAgentId(event.currentTarget.value); }}>
            {!agents.length && <option value="">{status === "loading" ? "正在连接…" : status === "offline" ? "智能体加载失败" : "没有可用智能体"}</option>}
            {agents.map((agent) => <option key={agent.agentId} value={agent.agentId}>{agent.agentName}</option>)}
          </select>
          <ChevronDown size={13} class="select-chevron" />
        </div>
        <div class="heading-tools">
          <button class="icon-button" title="刷新智能体" aria-label="刷新智能体" disabled={busy || status === "loading"}
            onClick={() => setRevision((value) => value + 1)}><RefreshCw size={15} class={status === "loading" ? "spin" : ""} /></button>
          <button class="icon-button" title="新建对话" aria-label="新建对话" onClick={() => { clearConversation(); input.current?.focus(); }}>
            <MessageSquarePlus size={17} />
          </button>
        </div>
      </header>
      {agentError && <p class="chat-service-error" role="alert">{agentError}</p>}
      <div ref={scroll} class="chat-transcript" role="log" aria-label="对话消息">
        {messages.length === 0 && (
          <div class="chat-empty">
            <span class="empty-icon"><Sparkles size={25} /></span>
            <h2>HuaSSH 助手</h2>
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
            {!!message.tools?.length && <div class="tool-trace" aria-label="工具执行记录">
              {message.tools.map((tool) => <ToolDetails key={tool.id} tool={tool} />)}
            </div>}
            {message.text && (message.role === "assistant" ? <Suspense fallback={<div class="message-text">{message.text}</div>}>
              <MessageBody text={message.text} /></Suspense> : <div class="message-text">{message.text}</div>)}
            {message.role === "assistant" && (message.steps || message.duration !== undefined) && <div class="message-summary">
              {!!message.steps && <span>{message.steps} 步</span>}
              {!!message.tools?.length && <span>{message.tools.length} 个工具</span>}
              {message.duration !== undefined && <span>{message.duration.toFixed(1)} 秒</span>}
              {!!message.text && <CopyReply text={message.text} />}
            </div>}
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
          <span class="chat-target-name">{terminalSessionId ? `已连接终端 · ${connection.profile?.name ?? "SSH"}` : "未绑定服务端终端"}</span>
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
              : <button type="submit" class="send-button" title={blocked ? "正在读取远程目录" : status === "loading" ? "正在加载智能体"
                : status === "offline" ? "智能体列表加载失败" : !selected ? "没有可用智能体" : "发送消息"} aria-label="发送消息"
                disabled={blocked || !draft.trim() || !selected || status !== "ready"}><Send size={16} /></button>}
          </div>
        </form>
      </div>
    </section>
  );
}

function ToolDetails({ tool }: { tool: ToolUpdate }) {
  const Icon = tool.status === "running" ? LoaderCircle : tool.status === "success" ? CheckCircle2
    : tool.status === "error" ? XCircle : Wrench;
  const status = { running: "执行中", success: "成功", error: "失败", unknown: "未返回结果" }[tool.status];
  const task = toolText(tool.args, ["request"]);
  const result = toolText(tool.output, ["output", "result", "error", "suggestion"], true);
  return <details class="tool-item" data-status={tool.status}>
    <summary><ChevronRight size={13} class="tool-chevron" /><Icon size={14} class={tool.status === "running" ? "spin" : ""} />
      <strong>{tool.name}</strong><span>{status}</span></summary>
    {tool.source && <div class="tool-source">{tool.nested && <GitFork size={13} />}{tool.source}</div>}
    {task && <div class="tool-description">{task}</div>}
    {result !== undefined && <div class="tool-detail"><span>结果</span><pre>{result || "无输出"}</pre></div>}
  </details>;
}

function toolText(value: string | undefined, fields: string[], allowPlain = false): string | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    // 展示层只提取明确的文字字段，不把 command、会话 ID 或其它嵌套参数转成用户消息。
    if (isRecord(parsed)) {
      const texts = fields.flatMap((field) => typeof parsed[field] === "string" ? [parsed[field] as string] : []);
      return texts.length ? [...new Set(texts)].join("\n\n") : undefined;
    }
    return allowPlain && typeof parsed === "string" ? parsed : undefined;
  } catch {
    // 普通结果文字保留；参数或无法解析的 JSON 不回退为原文，避免重新暴露整包数据。
    return allowPlain && !/^[\s]*[\[{]/.test(value) ? value : undefined;
  }
}

function CopyReply({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return <button type="button" class="icon-button" aria-label="复制回复" title={copied ? "已复制" : "复制回复"}
    onClick={() => void navigator.clipboard.writeText(text).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1800); }, () => {})}>
    {copied ? <Check size={13} /> : <Copy size={13} />}
  </button>;
}
