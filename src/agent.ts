export type Agent = { agentId: string; agentName: string };
type Context = { agentId: string; userId: string };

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
  base: string, context: Context & { sessionId: string; message: string }, signal: AbortSignal,
) {
  // 只发用户手动提交的文字，不读取 SSH 配置和终端缓冲区。
  const data = await request(base, "chat", context, signal);
  if (!record(data) || typeof data.content !== "string" || !data.content.trim()) {
    throw new Error("智能体没有返回可显示的内容。");
  }
  return data.content;
}
