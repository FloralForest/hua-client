import { PanelRightClose, PanelRightOpen } from "lucide-preact";
import { useRef, useState } from "preact/hooks";
import type { ThemeName } from "../themeStore";
import BookmarkSidebar from "./components/BookmarkSidebar";
import ChatPanel from "./components/ChatPanel";
import DrawioEditor from "./components/DrawioEditor";
import ResizeDivider from "./components/ResizeDivider";
import { useAgentChat } from "./hooks/useAgentChat";
import "./diagram.css";

export default function DiagramWorkspace({ base, theme }: { base: string; theme: ThemeName }) {
  const chat = useAgentChat(base);
  const [open, setOpen] = useState(true);
  const [bookmarkWidth, setBookmarkWidth] = useState(200);
  const [assistantWidth, setAssistantWidth] = useState(340);
  const toggle = useRef<HTMLButtonElement>(null);
  function closeChat() { setOpen(false); requestAnimationFrame(() => toggle.current?.focus()); }
  return <div className={`diagram-root diagram-workspace${open ? " is-chat-open" : ""}`}
    style={{ "--bookmark-width": `${bookmarkWidth}px`, "--assistant-width": `${assistantWidth}px` }}>
    <BookmarkSidebar chatState={chat} />
    {chat.bookmarksReady && <>
      <ResizeDivider className="bookmark-divider" label="调整绘图书签宽度" paneId="flow-bookmark-pane"
        reserveId="flow-editor" reserve={650} min={160} max={320} initial={200} onResize={setBookmarkWidth} />
      <DrawioEditor key={chat.activeBookmarkId} diagram={chat.diagram} theme={theme} onDiagramApplied={chat.markDiagramApplied}
        toolbarActions={<button ref={toggle} className="icon-button" type="button" title={open ? "收起流程助手" : "展开流程助手"}
          aria-label={open ? "收起流程助手" : "展开流程助手"} aria-expanded={open} aria-controls="agent-chat-panel"
          onClick={() => setOpen((current) => !current)}>{open ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}</button>} />
      {open && <ResizeDivider className="assistant-divider" label="调整流程助手宽度" paneId="agent-chat-panel"
        reserveId="flow-editor" reserve={650} min={270} max={520} initial={340} direction={-1} onResize={setAssistantWidth} />}
    </>}
    <ChatPanel isOpen={open} onClose={closeChat} chatState={chat} appliedDiagramId={chat.appliedDiagramId} />
  </div>;
}
