export type Agent = { agentId: string; agentName: string };
type Context = { agentId: string; userId: string };
export type ChatProgress = { kind: "text"; text: string } | { kind: "tool_call" | "tool_result" };
const replyLimit = 250_000;
const lineLimit = 2_000_000;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function request(base: string, path: string, body: unknown, signal: AbortSignal) {
  const response = await fetch(`${base}/api/v1/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? { Accept: "application/json" } : {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "omit",
    signal,
  });
  if (!response.ok) throw new Error(`服务请求失败（HTTP ${response.status}）。`);
  const payload: unknown = await response.json();
  if (!record(payload) || payload.code !== "0000") throw new Error("智能体服务未完成请求，请检查后端日志。");
  return payload.data;
}

export async function loadAgents(base: string, signal: AbortSignal): Promise<Agent[]> {
  const data = await request(base, "query_ai_agent_config_list", undefined, signal);
  if (!Array.isArray(data)) throw new Error("智能体列表格式无效。");
  const result = new Map<string, Agent>();
  for (const entry of data) {
    if (record(entry) && typeof entry.agentId === "string" && entry.agentId
      && typeof entry.agentName === "string" && entry.agentName) {
      result.set(entry.agentId, { agentId: entry.agentId, agentName: entry.agentName });
    }
  }
  return [...result.values()];
}

export async function createSession(base: string, context: Context, signal: AbortSignal) {
  const data = await request(base, "create_session", context, signal);
  if (!record(data) || typeof data.sessionId !== "string" || !data.sessionId) {
    throw new Error("服务没有返回会话编号。");
  }
  return data.sessionId;
}

export async function sendChat(
  base: string, context: Context & { sessionId: string; message: string; terminalSessionId?: string }, signal: AbortSignal,
  onProgress: (event: ChatProgress) => void,
) {
  // 与后端 ChatRequestDTO 对齐，终端编号来自 open 接口，不是 connectionId 或聊天 sessionId。
  const { agentId, userId, sessionId, message, terminalSessionId } = context;
  const response = await fetch(base + "/api/v1/chat_stream", {
    method: "POST",
    headers: { Accept: "application/x-ndjson, text/plain", "Content-Type": "application/json" },
    body: JSON.stringify({ agentId, userId, sessionId, message, terminalSessionId }),
    credentials: "omit", cache: "no-store", redirect: "error", signal,
  });
  if (!response.ok) throw new Error("流式对话请求失败（HTTP " + response.status + "）。");
  if (!response.body) throw new Error("智能体没有返回回复流。");

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let remainder = "";
  let reply = "";
  let completed = false;

  function consume(line: string) {
    const item = line.trim();
    if (!item || item.startsWith(":")) return; // 心跳不算模型进度。
    if (item.length > lineLimit) throw new Error("智能体响应超出长度限制。");
    let event: unknown;
    try { event = JSON.parse(item); }
    catch { throw new Error("智能体返回了无法读取的流式事件。"); }
    if (!record(event) || typeof event.event !== "string") throw new Error("智能体事件格式不正确。");
    switch (event.event) {
      case "text": {
        if (typeof event.content !== "string" && typeof event.fullText !== "string") {
          throw new Error("智能体文本事件格式不正确。");
        }
        // fullText 是后端累积结果，不再追加一次，避免同一段回复重复出现。
        reply = typeof event.fullText === "string" ? event.fullText : reply + event.content;
        if (reply.length > replyLimit) throw new Error("智能体回复超出长度限制。");
        onProgress({ kind: "text", text: reply });
        break;
      }
      case "tool_call":
      case "tool_result":
        // 不展示工具原始内容，也不把收到事件当成工具执行成功。
        onProgress({ kind: event.event });
        break;
      case "done":
        if (typeof event.content === "string" && event.content !== reply) {
          if (event.content.length > replyLimit) throw new Error("智能体回复超出长度限制。");
          if (event.content || !reply) reply = event.content;
        }
        completed = true;
        break;
      case "error":
        throw new Error("智能体处理失败，请检查服务端日志。");
    }
  }

  try {
    while (!completed) {
      const { done, value } = await reader.read();
      if (done) {
        consume(remainder + decoder.decode());
        break;
      }
      // UTF-8 字符或一条 JSON 都可能跨多个网络分片。
      const lines = (remainder + decoder.decode(value, { stream: true })).split("\n");
      remainder = lines.pop() ?? "";
      for (const line of lines) {
        consume(line);
        if (completed) break;
      }
      if (!completed && remainder.length > lineLimit) throw new Error("智能体响应超出长度限制。");
    }
    if (!completed) throw new Error("回复中断，未收到完成事件。");
    if (!reply.trim()) throw new Error("智能体没有返回可显示的内容。");
    return reply;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
