import { apiOrigin, isRecord, request } from "./api/request";
import { authFetch } from "./auth/session";

export type Agent = { agentId: string; agentName: string; requiresTerminal: boolean };
type Context = { agentId: string; userId: string };
export type ToolUpdate = {
  id: string; name: string; args?: string; output?: string;
  status: "running" | "success" | "error" | "unknown"; source?: string; nested: boolean;
};
export type ChatProgress = { kind: "text"; text: string }
  | { kind: "tool_call" | "tool_result"; tool: ToolUpdate }
  | { kind: "status"; stage: string }
  | { kind: "round_end"; step: number; continuing: boolean; totalTools: number }
  | { kind: "done"; steps: number; totalTools: number; reason: string };
const replyLimit = 250_000;
const lineLimit = 2_000_000;

export async function loadAgents(base: string, signal: AbortSignal): Promise<Agent[]> {
  const data = await request(base, "GET", "/api/v1/query_ai_agent_config_list", { signal });
  if (!Array.isArray(data)) throw new Error("智能体列表格式无效。");
  const result = new Map<string, Agent>();
  for (const entry of data) {
    if (isRecord(entry) && typeof entry.agentId === "string" && entry.agentId
      && typeof entry.agentName === "string" && entry.agentName) {
      result.set(entry.agentId, { agentId: entry.agentId, agentName: entry.agentName,
        // 兼容旧后端已知的 SSH 编号；未知智能体不凭名称获得服务器执行权限。
        requiresTerminal: typeof entry.requiresTerminal === "boolean" ? entry.requiresTerminal : entry.agentId === "100000" });
    }
  }
  return [...result.values()];
}

export async function createSession(base: string, context: Context, signal: AbortSignal) {
  const data = await request(base, "POST", "/api/v1/create_session", { body: { ...context, newSession: true }, signal });
  if (!isRecord(data) || typeof data.sessionId !== "string" || !data.sessionId) throw new Error("服务没有返回会话编号。");
  return data.sessionId;
}

const textValue = (value: unknown) => typeof value === "string" ? value : undefined;
const countValue = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
const displayValue = (value: unknown) => typeof value === "string" ? value
  : value === undefined ? undefined : JSON.stringify(value, null, 2);

export async function sendChat(
  base: string, context: Context & { sessionId: string; message: string; terminalSessionId?: string }, signal: AbortSignal,
  onProgress: (event: ChatProgress) => void,
) {
  // 绑定真实 Shell ID；前端只消费执行事件，不把模型文本再次当作命令发送。
  const response = await authFetch(apiOrigin(base) + "/api/v1/chat_stream", {
    method: "POST",
    headers: { Accept: "text/event-stream, application/x-ndjson", "Content-Type": "application/json" },
    body: JSON.stringify(context), cache: "no-store", redirect: "error", signal,
  });
  if (!response.ok) throw new Error(`流式对话请求失败（HTTP ${response.status}）。`);
  if (!response.body) throw new Error("智能体没有返回回复流。");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let remainder = "";
  let reply = "";
  let completed = false;
  let sse = response.headers.get("Content-Type")?.includes("text/event-stream") ?? false;
  let eventName = "message";
  let dataLines: string[] = [];
  let dataSize = 0;
  let anonymousTool = 0;

  function consume(payload: string, name = "message") {
    if (!payload.trim() || payload.trim() === "[DONE]") return;
    let event: unknown;
    try { event = JSON.parse(payload); }
    catch { throw new Error("智能体返回了无法读取的流式事件。"); }
    if (!isRecord(event)) throw new Error("智能体事件格式不正确。");
    const type = typeof event.event === "string" ? event.event : name;
    switch (type) {
      case "text": {
        if (typeof event.content !== "string" && typeof event.fullText !== "string") throw new Error("智能体文本事件格式不正确。");
        reply = typeof event.fullText === "string" ? event.fullText : reply + event.content;
        if (reply.length > replyLimit) throw new Error("智能体回复超出长度限制。");
        onProgress({ kind: "text", text: reply });
        break;
      }
      case "status":
        // 状态事件可能包含内部 Session 内容；界面只消费阶段，不把 stateDelta 作为回复。
        onProgress({ kind: "status", stage: textValue(event.stage) ?? "thinking" });
        break;
      case "tool_call":
      case "tool_result": {
        const named = typeof event.toolName === "string";
        const status = event.status === "success" || event.status === "error" || event.status === "running" ? event.status
          : type === "tool_call" ? "running" : "unknown";
        onProgress({ kind: type, tool: {
          id: textValue(event.toolCallId) ?? `anonymous-${++anonymousTool}`,
          name: textValue(event.toolName) ?? "工具", status,
          args: named ? displayValue(event.toolArgs) : undefined,
          output: named && type === "tool_result" ? displayValue(event.content) : undefined,
          source: textValue(event.sourceAgent) ?? textValue(event.author), nested: event.nested === true,
        } });
        break;
      }
      case "round_end": {
        const step = isRecord(event.stepInfo) ? event.stepInfo : {};
        onProgress({ kind: "round_end", step: countValue(step.currentStep),
          continuing: step.shouldContinue === true, totalTools: countValue(step.totalToolCalls) });
        break;
      }
      case "done": {
        const finalText = textValue(event.fullText) ?? textValue(event.content);
        if (finalText !== undefined && (finalText || !reply)) reply = finalText;
        if (reply.length > replyLimit) throw new Error("智能体回复超出长度限制。");
        completed = true;
        onProgress({ kind: "done", steps: countValue(event.totalSteps),
          totalTools: countValue(event.totalToolCalls), reason: textValue(event.stopReason) ?? "completed" });
        break;
      }
      case "error":
        throw new Error(textValue(event.content)?.slice(0, 500) || "智能体处理失败，请检查服务端日志。");
    }
  }

  function dispatch() {
    if (dataLines.length) consume(dataLines.join("\n"), eventName);
    dataLines = [];
    dataSize = 0;
    eventName = "message";
  }

  function line(input: string) {
    const value = input.endsWith("\r") ? input.slice(0, -1) : input;
    if (value.length > lineLimit) throw new Error("智能体响应超出长度限制。");
    if (value.startsWith(":")) return;
    if (/^(data|event|id|retry):/.test(value)) sse = true;
    if (!sse) { if (value.trim()) consume(value); return; }
    if (!value) { dispatch(); return; }
    const colon = value.indexOf(":");
    const field = colon < 0 ? value : value.slice(0, colon);
    let content = colon < 0 ? "" : value.slice(colon + 1);
    if (content.startsWith(" ")) content = content.slice(1);
    if (field === "event") eventName = content;
    if (field === "data") {
      dataSize += content.length;
      if (dataSize > lineLimit) throw new Error("智能体响应超出长度限制。");
      dataLines.push(content);
    }
  }

  try {
    while (!completed) {
      const { done, value } = await reader.read();
      if (done) {
        if (remainder) line(remainder + decoder.decode());
        else decoder.decode();
        if (!completed) dispatch();
        break;
      }
      // 同时支持本版 SSE 和旧版 NDJSON；UTF-8 字符、事件边界都可能跨网络分片。
      const lines = (remainder + decoder.decode(value, { stream: true })).split("\n");
      remainder = lines.pop() ?? "";
      for (const chunk of lines) { line(chunk); if (completed) break; }
      if (remainder.length > lineLimit) throw new Error("智能体响应超出长度限制。");
    }
    if (!completed) throw new Error("回复中断，未收到完成事件。");
    if (!reply.trim()) throw new Error("智能体没有返回可显示的内容。");
    return reply;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
