/** 绘图复用 HuaSSH 服务地址；固定 Agent，不将 SSH 会话或认证配置发送到绘图接口。 */
export const DRAWING_AGENT_ID = "100004";
export const API_CONFIG = {
  timeoutMs: 180_000,
  diagramChatTimeoutMs: 15 * 60_000,
  paths: {
    agents: "/api/v1/query_ai_agent_config_list",
    createSession: "/api/v1/create_session",
    chat: "/api/v1/chat",
    chatProgress: "/api/v1/chat_progress",
    chatStream: "/api/v1/chat_stream",
  },
} as const;

let identity: string | undefined;
export function drawingUserId() {
  if (identity) return identity;
  const key = "huassh:diagram-user:v1";
  try {
    const saved = localStorage.getItem(key);
    if (saved && /^drawing-[a-f0-9-]{36}$/.test(saved)) return identity = saved;
    identity = `drawing-${crypto.randomUUID()}`;
    localStorage.setItem(key, identity);
  } catch { identity ??= `drawing-${crypto.randomUUID()}`; }
  return identity;
}
