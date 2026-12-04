import { isRecord, request } from "./api/request";

export type HistorySession = { sessionId: string; title: string; updatedAt: number; messageCount: number };
export type HistoryMessage = { id: string; role: "user" | "assistant"; content: string; createdAt: number };
export type HistoryPage = { messages: HistoryMessage[]; hasMore: boolean; nextBeforeId: string | null };
type Context = { agentId: string; userId: string };
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const invalid = () => new Error("聊天历史数据格式不正确。");
export async function listChatSessions(base: string, context: Context, signal: AbortSignal): Promise<HistorySession[]> {
  const data = await request(base, "GET", "/api/v1/chat/sessions", { query: context, signal });
  if (!Array.isArray(data) || data.length > 100) throw invalid();
  const ids = new Set<string>();
  return data.map((item) => {
    if (!isRecord(item) || !text(item.sessionId, 64) || ids.has(item.sessionId) || typeof item.title !== "string" || item.title.length > 200
      || !count(item.updatedAt) || !count(item.messageCount)) throw invalid();
    ids.add(item.sessionId);
    return { sessionId: item.sessionId, title: item.title, updatedAt: item.updatedAt, messageCount: item.messageCount };
  });
}
export async function loadChatMessages(base: string, context: Context & { sessionId: string }, signal: AbortSignal, beforeId?: string): Promise<HistoryPage> {
  const data = await request(base, "GET", "/api/v1/chat/messages", { query: { ...context, ...(beforeId ? { beforeId } : {}) }, signal });
  if (!isRecord(data) || !Array.isArray(data.messages) || data.messages.length > 100 || typeof data.hasMore !== "boolean"
    || data.nextBeforeId !== null && (typeof data.nextBeforeId !== "string" || !/^[1-9]\d{0,18}$/.test(data.nextBeforeId))
    || data.hasMore && !data.nextBeforeId) throw invalid();
  const ids = new Set<string>();
  const messages = data.messages.map((item: unknown): HistoryMessage => {
    if (!isRecord(item) || !text(item.id, 19) || !/^[1-9]\d*$/.test(item.id) || ids.has(item.id)
      || item.role !== "user" && item.role !== "assistant" || typeof item.content !== "string" || item.content.length > 60000 || !count(item.createdAt)) throw invalid();
    ids.add(item.id);
    return { id: item.id, role: item.role, content: item.content, createdAt: item.createdAt };
  });
  return { messages, hasMore: data.hasMore, nextBeforeId: data.nextBeforeId as string | null };
}

// 浏览器仅保存匿名身份和会话指针，正文由后端保存；这些编号不是登录凭据。
export function chatIdentity(base: string, agentId: string, target: string) {
  const key = `huassh:chat-identity:v1:${encodeURIComponent(base)}:${encodeURIComponent(agentId)}:${encodeURIComponent(target)}`;
  let userId = localStorage.getItem(key);
  if (!userId) { userId = `huassh-${crypto.randomUUID()}`; localStorage.setItem(key, userId); }
  if (!/^huassh-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(userId)) throw new Error("聊天身份存储损坏，未覆盖原数据。");
  return userId;
}
export const activeChatKey = (base: string, userId: string) => `huassh:chat-active:v1:${encodeURIComponent(base)}:${userId}`;
export const selectedAgentKey = (base: string) => `huassh:chat-agent:v1:${encodeURIComponent(base)}`;
