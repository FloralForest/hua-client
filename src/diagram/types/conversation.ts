import type { ChatMessage, DiagramUpdate } from "./api";

export type ConversationMode = "diagram" | "conversation";

/** 本地书签 ID 与服务端 SessionID 分开：新建书签不必先调用服务端。 */
export interface ConversationBookmark {
  id: string;
  title: string;
  agentId: string;
  createdAt: number;
  updatedAt: number;
  sessionId: string | null;
  messages: ChatMessage[];
  /** 仅保存服务端返回、且已由 draw.io 确认加载的 XML，不保存画布截图或编辑器导出数据。 */
  diagram: DiagramUpdate | null;
}

/** 一个 localStorage 条目原子保存同一工作区的列表、当前书签及其内容。 */
export interface ConversationArchive {
  version: 1;
  userId: string;
  mode: ConversationMode;
  agentId: string;
  activeId: string;
  bookmarks: ConversationBookmark[];
}
