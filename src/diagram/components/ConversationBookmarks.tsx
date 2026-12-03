"use client";

import { BookMarked, MessageSquarePlus, PanelLeftClose, Trash2 } from "lucide-preact";
import type { AgentChatState } from "../hooks/useAgentChat";

export default function ConversationBookmarks({ chatState, mode, onNew, onClose, onSelected }: {
  chatState: AgentChatState;
  mode: "diagram" | "conversation";
  onNew?: () => void;
  onClose?: () => void;
  onSelected?: () => void;
}) {
  const { bookmarks, activeBookmarkId, selectBookmark, deleteBookmark, storageError, bookmarksReady, isApplyingDiagram } = chatState;
  return (
    <section className="bookmark-section" aria-label={mode === "diagram" ? "流程图对话书签" : "聊天对话书签"}>
      <header className="bookmark-heading">
        <h2><BookMarked size={15} aria-hidden="true" />对话书签 <span>{bookmarks.length}</span></h2>
        <div className="bookmark-actions">
          {onNew && <button className="icon-button" type="button" aria-label="新建对话书签" title="新建对话书签" onClick={onNew}><MessageSquarePlus size={17} /></button>}
          {onClose && <button className="icon-button bookmark-mobile-close" type="button" aria-label="收起对话书签" title="收起对话书签" onClick={onClose}><PanelLeftClose size={17} /></button>}
        </div>
      </header>
      {!bookmarksReady && <p className="bookmark-state" role="status">正在读取书签</p>}
      <ul className="bookmark-list">
        {bookmarks.map((bookmark) => (
          <li key={bookmark.id} data-bookmark-id={bookmark.id} className={`bookmark-item${activeBookmarkId === bookmark.id ? " is-active" : ""}`}>
            <button className="bookmark-select" type="button" aria-current={activeBookmarkId === bookmark.id ? "true" : undefined}
              title={bookmark.title} onClick={() => { selectBookmark(bookmark.id); onSelected?.(); }}>
              <span className="bookmark-title">{bookmark.title}</span>
              <span className="bookmark-meta"><time dateTime={new Date(bookmark.updatedAt).toISOString()}>{new Date(bookmark.updatedAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</time><span>{bookmark.messages.filter((message) => message.role === "user").length} 条提问</span></span>
            </button>
            <button className="icon-button bookmark-delete" type="button" title={`删除对话：${bookmark.title}`} aria-label={`删除对话：${bookmark.title}`}
              onClick={() => deleteBookmark(bookmark.id)}><Trash2 size={15} /></button>
          </li>
        ))}
      </ul>
      {isApplyingDiagram && <p className="bookmark-state" role="status">等待画布确认，本次结果尚未保存</p>}
      {storageError && <p className="bookmark-error" role="alert">{storageError}</p>}
    </section>
  );
}
