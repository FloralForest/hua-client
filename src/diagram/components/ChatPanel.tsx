"use client";

import { ArrowUpLeft, Bot, MessageSquarePlus, PanelRightClose, RefreshCw, SendHorizontal, Square, UserRound, Workflow } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import type { AgentChatState } from "../hooks/useAgentChat";
import ChatProgress from "./ChatProgress";

const MAX_LENGTH = 4000;
const INPUT_MAX_HEIGHT = 208;
// 用六节点的完整分支流程控制示例规模，减少生成内容并便于一屏查看。
const DIAGRAM_EXAMPLES = [
  {
    title: "绘制请假审批流程图",
    prompt: "请绘制简洁的请假审批流程图，只用 6 个节点。\n"
      + "开始 → 提交请假 → 审批通过？\n"
      + "是 → 通知通过 → 结束；否 → 通知驳回 → 同一个结束节点。\n"
      + "从左到右布局，判断后上下分支汇合。整体不超过 700×360，中文短标签，连线不交叉；不要增加其他节点、泳道或说明。",
  },
  {
    title: "绘制文件格式校验流程图",
    prompt: "请绘制简洁的文件格式校验流程图，只用 6 个节点。\n"
      + "开始 → 选择文件 → 格式符合要求？\n"
      + "是 → 接收文件 → 结束；否 → 提示格式错误 → 同一个结束节点。\n"
      + "从左到右布局，判断后上下分支汇合。整体不超过 700×360，中文短标签，连线不交叉；不要增加其他节点、泳道或说明。",
  },
];

export default function ChatPanel({ isOpen, onClose, chatState, appliedDiagramId = "" }: {
  isOpen: boolean;
  onClose?: () => void;
  chatState: AgentChatState;
  appliedDiagramId?: string;
}) {
  const { messages, phase, failure, agents, agentId, listState, listError, send, stop, resetConversation, reloadAgents, draftRevision, execution } = chatState;
  const isReplying = phase !== "idle";
  const canSend = listState === "ready" && !!agentId && !isReplying && chatState.bookmarksReady && !chatState.isApplyingDiagram;
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const followBottomRef = useRef(true);
  const wasOpenRef = useRef(isOpen);
  const selected = agents.find((agent) => agent.agentId === agentId);
  const prefix = "agent";
  const turns = messages.filter((message) => message.role === "user").length;
  const agentName = "流程助手";
  const activeBookmark = chatState.bookmarks.find((bookmark) => bookmark.id === chatState.activeBookmarkId);
  const savedDiagramIds = new Set(!chatState.storageError ? activeBookmark?.messages.filter((message) => message.diagramXml).map((message) => message.id) : []);
  const localHistoryOnly = !!activeBookmark?.messages.length && !activeBookmark.sessionId && !isReplying && !chatState.isApplyingDiagram;

  useEffect(() => { setDraft(""); followBottomRef.current = true; }, [draftRevision]);

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) inputRef.current?.focus();
    wasOpenRef.current = isOpen;
    const list = listRef.current;
    // 用户主动往上翻记录时，不因新增回复强行拉回底部。
    if (isOpen && list && followBottomRef.current) list.scrollTop = list.scrollHeight;
  }, [messages, isReplying, isOpen, failure]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input || !isOpen) return;
    function fit() {
      if (!input) return;
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, INPUT_MAX_HEIGHT)}px`;
    }
    fit();
    let previousWidth = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === previousWidth) return;
      previousWidth = input.clientWidth;
      fit();
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [draft, isOpen]);

  function newConversation() {
    resetConversation();
    setDraft("");
    followBottomRef.current = true;
    inputRef.current?.focus();
  }

  function sendMessage() {
    const content = draft.trim();
    if (!content || content.length > MAX_LENGTH || !canSend) return;
    followBottomRef.current = true;
    // hook 内另有同步防重标记，避免 React 更新前的快速连续提交。
    void send(content);
    setDraft("");
    inputRef.current?.focus();
  }

  function handleSubmit(event: JSX.TargetedSubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    sendMessage();
  }

  function handleKeyDown(event: JSX.TargetedKeyboardEvent<HTMLTextAreaElement>) {
    // 普通 Enter 保留浏览器换行；仅组合键发送，输入法确认和长按重复事件不能触发提交。
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey
      && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!event.repeat) sendMessage();
    }
  }

  function fillExample(prompt: string) {
    // 示例只改草稿，不创建会话、不调用模型；用户可先编辑，再主动发送。
    setDraft(prompt);
    inputRef.current?.focus();
  }

  return (
    <aside id={`${prefix}-chat-panel`} className="chat-panel" hidden={!isOpen} aria-labelledby={`${prefix}-chat-title`}>
      <header className="chat-header">
        <div className="chat-heading">
          <span className="agent-mark"><Bot size={21} aria-hidden="true" /></span>
          <div className="chat-title-group">
            <h2 id={`${prefix}-chat-title`}>{agentName}</h2>
          </div>
        </div>
        <div className="chat-header-actions">
              <button className="icon-button" type="button" title="新建对话" aria-label="新建对话" onClick={newConversation}>
                <MessageSquarePlus size={18} />
              </button>
              <button className="icon-button" type="button" title="收起对话" aria-label="收起对话" onClick={onClose}>
                <PanelRightClose size={18} />
              </button>
        </div>
      </header>

      <div className="agent-selection" id={`${prefix}-agent-sidebar`}>
        <div className="agent-select-row">
          <span className="agent-select-label">智能体</span>
          {/* 每种模式只绑定一个 Agent，身份信息不是可切换的下拉选项。 */}
          <div className="agent-identity" data-agent-id={selected?.agentId} data-state={listState}>
            <Bot size={16} aria-hidden="true" />
            <span title={selected?.agentName}>{selected?.agentName ?? (listState === "loading" ? "正在加载" : "暂无可用智能体")}</span>
          </div>
          <button className="icon-button" type="button" title="刷新智能体列表" aria-label="刷新智能体列表" disabled={isReplying || listState === "loading"} onClick={reloadAgents}><RefreshCw size={16} /></button>
        </div>
        {listState === "error" || listState === "missing" ? <p className="agent-list-error" role="alert">{listError}</p> : selected?.agentDesc ? <p className="agent-description" title={selected.agentDesc}>{selected.agentDesc}</p> : null}
      </div>

      <div
        id={`${prefix}-chat-messages`}
        className="chat-messages"
        ref={listRef}
        role="log"
        aria-label="对话记录"
        aria-live="polite"
        aria-relevant="additions"
        tabIndex={0}
        onScroll={() => {
          const list = listRef.current;
          if (list) followBottomRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
        }}
      >
        {localHistoryOnly && <p className="session-notice" role="status">当前书签仅恢复了本地记录，继续发送会新建服务端会话，旧消息不会自动补发给模型。</p>}
        <div className="conversation-divider"><span>当前对话</span></div>
        {messages.map((message) => (
          <article className={`chat-message message-${message.role}`} key={message.id} aria-label={message.role === "user" ? "用户消息" : "智能体回复"}>
            <div className="message-meta">
              {message.role === "agent" ? <Bot size={15} aria-hidden="true" /> : <UserRound size={15} aria-hidden="true" />}
              <span>{message.role === "user" ? "你" : agentName}</span>
              {message.time && <time>{message.time}</time>}
            </div>
            <div className="message-bubble">
              {message.diagramXml ? (
                <>
                  <p className="diagram-message-status">{appliedDiagramId === message.id ? "图表已加载到画布。" : savedDiagramIds.has(message.id) ? "图表已保存。" : "图表已生成，等待画布加载。"}</p>
                  <details className="diagram-source"><summary>图表 XML</summary><pre>{message.diagramXml}</pre></details>
                </>
              ) : message.content}
            </div>
            {message.diagramError && <p className="diagram-warning" role="alert">{message.diagramError}</p>}
            {failure?.messageId === message.id && (
              <div className="message-failure" role="alert">
                <p>{failure.message}</p>
                <p className="retry-boundary">重试可能再次消耗模型额度或执行工具。</p>
                <button className="text-button" type="button" disabled={!canSend} onClick={() => void send(failure.content, failure.messageId)}><RefreshCw size={14} />重试本条</button>
              </div>
            )}
          </article>
        ))}
      </div>

      <form className="chat-composer" onSubmit={handleSubmit}>
        {execution && <ChatProgress key={execution.startedAt} execution={execution} creating={phase === "creating"} rendering={chatState.isApplyingDiagram} />}
        {turns === 0 && !isReplying && (
          <div className="composer-suggestions" role="group" aria-label="绘图示例">
            {DIAGRAM_EXAMPLES.map((example) => (
              <button className="composer-suggestion" type="button" key={example.title}
                title={`填入示例：${example.title}`} onClick={() => fillExample(example.prompt)}>
                <Workflow size={16} aria-hidden="true" />
                <span>{example.title}</span>
                <ArrowUpLeft size={15} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
        <div className="composer-input">
          <textarea
            ref={inputRef}
            aria-label="输入消息"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            placeholder="描述你的流程或问题…"
            value={draft}
            rows={4}
            maxLength={MAX_LENGTH}
            onInput={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={handleKeyDown}
          />
          <div className="composer-toolbar">
            <span className="character-count" aria-label={`已输入 ${draft.length} 字，最多 ${MAX_LENGTH} 字`}>{draft.length} / {MAX_LENGTH}</span>
            {isReplying ? (
              <button className="send-button is-stopping" type="button" aria-label="停止等待" title="停止等待（不保证服务端取消）" onClick={stop}>
                <Square size={16} fill="currentColor" />
              </button>
            ) : (
              <button className="send-button" type="submit" aria-label="发送消息" title="发送消息（Ctrl / Command + Enter）" disabled={!draft.trim() || !canSend}>
                <SendHorizontal size={19} />
              </button>
            )}
          </div>
        </div>
        <p className="composer-notice">回答来自所选智能体 · 请核对重要信息</p>
      </form>
    </aside>
  );
}
