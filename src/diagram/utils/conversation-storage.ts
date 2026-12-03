import type { ChatMessage, DiagramUpdate } from "../types/api";
import type { ConversationArchive, ConversationBookmark, ConversationMode } from "../types/conversation";

export function conversationStorageKey(userId: string, mode: ConversationMode, agentId: string) {
  return `huassh:diagram-archive:v1:${encodeURIComponent(userId)}:${mode}:${encodeURIComponent(agentId)}`;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function text(value: unknown): value is string { return typeof value === "string" && !!value.trim(); }
function timestamp(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime()); }
function invalid(): never { throw new Error("本地书签格式不正确"); }

function message(value: unknown): ChatMessage {
  if (!object(value) || !text(value.id) || value.id === "welcome" || (value.role !== "user" && value.role !== "agent") || typeof value.content !== "string") return invalid();
  if ((value.time !== undefined && typeof value.time !== "string")
    || (value.diagramXml !== undefined && !text(value.diagramXml))
    || (value.diagramError !== undefined && typeof value.diagramError !== "string")) return invalid();
  // 白名单提取，不能把整个接口响应、密钥或额外的内部字段混进本地结构。
  return { id: value.id, role: value.role, content: value.content,
    ...(typeof value.time === "string" ? { time: value.time } : {}),
    ...(typeof value.diagramXml === "string" ? { diagramXml: value.diagramXml } : {}),
    ...(typeof value.diagramError === "string" ? { diagramError: value.diagramError } : {}) };
}

function bookmark(value: unknown, agentId: string, mode: ConversationMode): ConversationBookmark {
  if (!object(value) || !text(value.id) || !text(value.title) || value.agentId !== agentId
    || !timestamp(value.createdAt) || !timestamp(value.updatedAt) || value.updatedAt < value.createdAt
    || (value.sessionId !== null && !text(value.sessionId)) || !Array.isArray(value.messages)) return invalid();
  const messages = value.messages.map(message);
  if (new Set(messages.map((item) => item.id)).size !== messages.length) return invalid();
  let diagram: DiagramUpdate | null = null;
  if (value.diagram !== null) {
    if (mode !== "diagram" || !object(value.diagram) || !text(value.diagram.id) || !text(value.diagram.xml)) return invalid();
    diagram = { id: value.diagram.id, xml: value.diagram.xml };
    if (!messages.some((item) => item.role === "agent" && item.id === diagram?.id && item.diagramXml === diagram.xml)) return invalid();
  }
  return { id: value.id, title: value.title, agentId, createdAt: value.createdAt, updatedAt: value.updatedAt,
    sessionId: value.sessionId, messages, diagram };
}

/** 存储也属于不可信输入。损坏或其他版本的数据交给调用方提示，不静默覆盖或清空。 */
export function parseConversationArchive(raw: string, userId: string, mode: ConversationMode, agentId: string): ConversationArchive {
  const value: unknown = JSON.parse(raw);
  if (!object(value) || value.version !== 1 || value.userId !== userId || value.mode !== mode || value.agentId !== agentId
    || !text(value.activeId) || !Array.isArray(value.bookmarks) || !value.bookmarks.length) return invalid();
  const bookmarks = value.bookmarks.map((item) => bookmark(item, agentId, mode));
  if (new Set(bookmarks.map((item) => item.id)).size !== bookmarks.length || !bookmarks.some((item) => item.id === value.activeId)) return invalid();
  return { version: 1, userId, mode, agentId, activeId: value.activeId, bookmarks: sortBookmarks(bookmarks) };
}

export function sortBookmarks(bookmarks: ConversationBookmark[]) {
  return [...bookmarks].sort((left, right) => right.updatedAt - left.updatedAt || right.createdAt - left.createdAt);
}

export function newBookmark(agentId: string, mode: ConversationMode, updatedAt = Date.now()): ConversationBookmark {
  return { id: crypto.randomUUID(), title: mode === "diagram" ? "新绘图对话" : "新聊天对话", agentId,
    createdAt: updatedAt, updatedAt, sessionId: null, messages: [], diagram: null };
}

export function readConversationArchive(userId: string, mode: ConversationMode, agentId: string): { archive: ConversationArchive | null; error: string; blocked: boolean; raw: string | null } {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(conversationStorageKey(userId, mode, agentId));
    if (raw === null) return { archive: null, error: "", blocked: false, raw };
    return { archive: parseConversationArchive(raw, userId, mode, agentId), error: "", blocked: false, raw };
  } catch {
    return { archive: null, error: "本地书签无法读取，原数据未覆盖。本次内容暂存于当前页面。", blocked: true, raw };
  }
}

export function writeConversationArchive(archive: ConversationArchive): string {
  try {
    // 单次 setItem 同时提交列表、消息和已确认 XML；失败时旧值仍在，不删除其他浏览器数据腾空间。
    localStorage.setItem(conversationStorageKey(archive.userId, archive.mode, archive.agentId), JSON.stringify(archive));
    return "";
  } catch {
    return "本地书签保存失败，可能空间不足或存储被禁用。旧记录未清理，本次内容仍在当前页面。";
  }
}
