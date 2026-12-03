"use client";

import { PanelLeftOpen } from "lucide-preact";
import { useRef, useState } from "preact/hooks";
import ConversationBookmarks from "./ConversationBookmarks";
import type { AgentChatState } from "../hooks/useAgentChat";

export default function BookmarkSidebar({ chatState }: { chatState: AgentChatState }) {
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  function close() {
    setOpen(false);
    toggleRef.current?.focus();
  }
  return (
    <div id="flow-bookmark-pane" className={`bookmark-sidebar${open ? " is-open" : ""}`} onKeyDown={(event) => {
      if (event.key === "Escape" && open) { event.preventDefault(); close(); }
    }}>
      <div className="bookmark-rail"><button ref={toggleRef} className="icon-button" type="button" title="展开对话书签" aria-label="展开对话书签"
        aria-expanded={open} aria-controls="diagram-bookmark-sidebar" onClick={() => setOpen((current) => !current)}><PanelLeftOpen size={19} /></button></div>
      {open && <button className="bookmark-backdrop" type="button" aria-label="关闭对话书签" onClick={close} />}
      <aside id="diagram-bookmark-sidebar" className="bookmark-sidebar-content" aria-label="绘图书签侧栏">
        <ConversationBookmarks mode="diagram" chatState={chatState} onClose={close} onSelected={close}
          onNew={() => { chatState.resetConversation(); close(); }} />
      </aside>
    </div>
  );
}
