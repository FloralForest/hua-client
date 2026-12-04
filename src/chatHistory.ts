import { isRecord, request } from "./api/request";
import { accountKey } from "./auth/identity";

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

// 只提交稳定业务范围，不再把随机浏览器 UUID 当用户；真实账号由后端 Session 绑定。
// 同一账号换浏览器或清理缓存后，仍能查询相同范围内的后端历史。
export function chatIdentity(agentId: string, target: string) {
  const scope = `${agentId}|${target}`;
  if (!agentId || scope.length > 128) throw new Error("聊天范围无效");
  return scope;
}
export const activeChatKey = (base: string, userId: string) => accountKey(`huassh:chat-active:v1:${encodeURIComponent(base)}:${userId}`);
export const selectedAgentKey = (base: string) => accountKey(`huassh:chat-agent:v1:${encodeURIComponent(base)}`);
