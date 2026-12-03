"use client";

import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { ApiError, chatWithProgress, createSession, queryAgents } from "../api/agent";
import type { AgentConfig, ChatFailure, ChatMessage, ChatProgressEvent, DiagramUpdate } from "../types/api";
import type { ConversationArchive, ConversationBookmark } from "../types/conversation";
import { DRAWING_AGENT_ID, drawingUserId } from "../config";
import { extractDiagram, parseDiagramReply } from "../utils/diagram";
import { conversationStorageKey, newBookmark, readConversationArchive, sortBookmarks, writeConversationArchive } from "../utils/conversation-storage";

const WELCOME: ChatMessage = { id: "welcome", role: "agent", content: "你好。请描述你想绘制的流程。" };
function time() { return new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }); }

type StepEvent = Extract<ChatProgressEvent, { kind: "stage" }>;
export type ChatExecution = {
  startedAt: number;
  accepted: boolean;
  finishedAt?: number;
  outcome?: "completed" | "failed";
  stages: (Pick<StepEvent, "id" | "stage"> & { startedAt: number; finishedAt?: number })[];
};

export function useAgentChat(base: string) {
  const userId = drawingUserId();
  const mode = "diagram";
  const requiredAgentId = DRAWING_AGENT_ID;
  // 同一浏览器连接不同后端时隔离书签和 Session，不把 SSH 身份或终端编号用于绘图。
  const storageUser = `${base}|${userId}`;
  const [agents, setAgents] = useState<AgentConfig[]>([]);
  const [agentId, setAgentId] = useState("");
  const [listState, setListState] = useState<"loading" | "ready" | "error" | "missing">("loading");
  const [listError, setListError] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME]);
  const [phase, setPhase] = useState<"idle" | "creating" | "chatting">("idle");
  const [execution, setExecution] = useState<ChatExecution | null>(null);
  const [failure, setFailure] = useState<ChatFailure | null>(null);
  const [revision, setRevision] = useState(0);
  const [archive, setArchive] = useState<ConversationArchive | null>(null);
  const [storageError, setStorageError] = useState("");
  const [diagram, setDiagram] = useState<DiagramUpdate | null>(null);
  const [appliedDiagramId, setAppliedDiagramId] = useState("");
  const [isApplyingDiagram, setIsApplyingDiagram] = useState(false);
  const archiveRef = useRef<ConversationArchive | null>(null);
  const messagesRef = useRef<ChatMessage[]>([WELCOME]);
  const diagramRef = useRef<DiagramUpdate | null>(null);
  const storageBlockedRef = useRef(false);
  const storedRawRef = useRef<string | null>(null);
  const requestStartedRef = useRef(false);
  const pendingDiagramRef = useRef<{
    bookmarkId: string; generation: number; diagram: DiagramUpdate; messages: ChatMessage[]; sessionId: string;
  } | null>(null);
  const sessionRef = useRef<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const pendingRef = useRef(false);
  const [draftRevision, setDraftRevision] = useState(0);
  const selectedAgentRef = useRef("");

  const showMessages = useCallback((value: ChatMessage[]) => {
    messagesRef.current = value;
    setMessages(value);
  }, []);

  const publishArchive = useCallback((value: ConversationArchive) => {
    archiveRef.current = value;
    setArchive(value);
    // 后端地址切换之后，旧请求不能继续写入另一个服务的本地记录。
    if (!storageBlockedRef.current && value.userId === storageUser) {
      try {
        // 再核对磁盘值，覆盖“原生确认框打开时其他标签页更新、storage 事件尚未处理”的情况。
        if (localStorage.getItem(conversationStorageKey(value.userId, value.mode, value.agentId)) !== storedRawRef.current) {
          storageBlockedRef.current = true;
          setStorageError("本地书签已被其他标签页更新。请刷新页面，本页未覆盖已有记录。");
          return;
        }
      } catch { /* 由统一写入函数返回存储不可用提示。 */ }
      const error = writeConversationArchive(value);
      setStorageError(error);
      if (!error) storedRawRef.current = JSON.stringify(value);
    }
  }, [storageUser]);

  const invalidateSession = useCallback(() => {
    sessionRef.current = null;
    const current = archiveRef.current;
    if (current) publishArchive({ ...current, bookmarks: current.bookmarks.map((item) => item.id === current.activeId ? { ...item, sessionId: null } : item) });
  }, [publishArchive]);

  const cancelCurrent = useCallback(() => {
    // 切换/删除时取消本页等待。未完成的服务端任务可能仍在运行，因此不能继续复用它的 Session。
    if (requestStartedRef.current || pendingDiagramRef.current) invalidateSession();
    generationRef.current++;
    controllerRef.current?.abort();
    controllerRef.current = null;
    pendingRef.current = false;
    requestStartedRef.current = false;
    pendingDiagramRef.current = null;
    setIsApplyingDiagram(false);
    setPhase("idle");
    setExecution(null);
  }, [invalidateSession]);

  const restoreBookmark = useCallback((bookmark: ConversationBookmark) => {
    sessionRef.current = bookmark.sessionId;
    showMessages([WELCOME, ...bookmark.messages]);
    const restored = bookmark.diagram && extractDiagram(bookmark.diagram.xml).kind === "diagram" ? bookmark.diagram : null;
    diagramRef.current = restored;
    setDiagram(restored);
    setAppliedDiagramId("");
    setFailure(null);
    setDraftRevision((current) => current + 1);
  }, [showMessages]);

  useEffect(() => {
    cancelCurrent();
    setAgents([]);
    setAgentId("");
    selectedAgentRef.current = "";
    archiveRef.current = null;
    setArchive(null);
    if (!userId) {
      showMessages([WELCOME]);
      diagramRef.current = null;
      setDiagram(null);
      return;
    }
    const loaded = readConversationArchive(storageUser, mode, requiredAgentId);
    storedRawRef.current = loaded.raw;
    const initial = newBookmark(requiredAgentId, mode);
    const value: ConversationArchive = loaded.archive ?? {
      version: 1, userId: storageUser, mode, agentId: requiredAgentId, activeId: initial.id, bookmarks: [initial],
    };
    const invalidDiagram = value.bookmarks.some((item) => item.diagram && extractDiagram(item.diagram.xml).kind !== "diagram");
    storageBlockedRef.current = loaded.blocked || invalidDiagram;
    setStorageError(invalidDiagram ? "本地书签的图表格式异常，原记录未覆盖。" : loaded.error);
    archiveRef.current = value;
    setArchive(value);
    restoreBookmark(value.bookmarks.find((item) => item.id === value.activeId)!);
    if (!loaded.archive && !storageBlockedRef.current) publishArchive(value);
    return cancelCurrent;
  }, [storageUser, userId, mode, requiredAgentId, cancelCurrent, publishArchive, restoreBookmark, showMessages]);

  useEffect(() => {
    if (!userId) return;
    function changed(event: StorageEvent) {
      if (event.key !== null && event.key !== conversationStorageKey(storageUser, mode, requiredAgentId)) return;
      // 不用旧标签页的快照覆盖其他标签页刚保存或删除的书签；刷新后再读最新版本。
      storageBlockedRef.current = true;
      setStorageError("另一个标签页更新了此模式的书签。请刷新页面，本页已暂停保存以避免覆盖。");
    }
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [storageUser, userId, mode, requiredAgentId]);

  function nextTimestamp(current: ConversationArchive) {
    return current.bookmarks.reduce((latest, item) => Math.max(latest, item.updatedAt + 1), Date.now());
  }

  function resetConversation() {
    if (!archiveRef.current) return;
    cancelCurrent();
    const current = archiveRef.current!;
    const bookmark = newBookmark(requiredAgentId, mode, nextTimestamp(current));
    publishArchive({ ...current, activeId: bookmark.id, bookmarks: [bookmark, ...current.bookmarks] });
    restoreBookmark(bookmark);
  }

  function selectBookmark(id: string) {
    if (archiveRef.current?.activeId === id || !archiveRef.current?.bookmarks.some((item) => item.id === id)) return;
    cancelCurrent();
    const current = archiveRef.current!;
    publishArchive({ ...current, activeId: id });
    restoreBookmark(current.bookmarks.find((item) => item.id === id)!);
  }

  function deleteBookmark(id: string) {
    const original = archiveRef.current;
    const target = original?.bookmarks.find((item) => item.id === id);
    if (!original || !target || !window.confirm(`删除对话“${target.title}”及其本地记录？此操作不可撤销。`)) return;
    if (id === original.activeId) cancelCurrent();
    const current = archiveRef.current!;
    const remaining = current.bookmarks.filter((item) => item.id !== id);
    if (!remaining.length) remaining.push(newBookmark(requiredAgentId, mode, nextTimestamp(current)));
    const activeId = id === current.activeId ? remaining[0].id : current.activeId;
    publishArchive({ ...current, activeId, bookmarks: remaining });
    if (id === current.activeId) restoreBookmark(remaining.find((item) => item.id === activeId)!);
  }

  function commitConversation(bookmarkId: string, completed: ChatMessage[], sessionId: string, rendered?: DiagramUpdate) {
    const current = archiveRef.current;
    if (!current || current.activeId !== bookmarkId) return;
    const firstQuestion = completed.find((item) => item.role === "user")?.content.replace(/\s+/g, " ").trim();
    const updatedAt = nextTimestamp(current);
    publishArchive({ ...current, bookmarks: sortBookmarks(current.bookmarks.map((item) => item.id !== bookmarkId ? item : {
      ...item, title: firstQuestion ? Array.from(firstQuestion).slice(0, 40).join("") : item.title, updatedAt, sessionId,
      messages: completed.filter((message) => message.id !== "welcome"), diagram: rendered ?? item.diagram,
    })) });
  }

  function markDiagramApplied(applied: DiagramUpdate) {
    if (diagramRef.current?.id !== applied.id || diagramRef.current.xml !== applied.xml) return;
    setAppliedDiagramId(applied.id);
    const pending = pendingDiagramRef.current;
    if (!pending || pending.bookmarkId !== archiveRef.current?.activeId || pending.generation !== generationRef.current
      || pending.diagram.id !== applied.id || pending.diagram.xml !== applied.xml) return;
    // 仅此处提交绘图回复：收到 HTTP 响应、autosave 或旧画布 load 都不能代替渲染确认。
    commitConversation(pending.bookmarkId, pending.messages, pending.sessionId, pending.diagram);
    pendingDiagramRef.current = null;
    setIsApplyingDiagram(false);
    setExecution((current) => current && { ...current, finishedAt: Date.now(), outcome: "completed" });
  }

  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    let active = true;
    setListState("loading");
    queryAgents(base, { signal: controller.signal }).then((list) => {
      if (!active) return;
      // 只展示本工作区配置的编号，列表排序或其他 Agent 增减都不能改变调用目标。
      const available = list.filter((agent) => agent.agentId === requiredAgentId);
      setAgents(available);
      if (!available.length) {
        if (selectedAgentRef.current) { cancelCurrent(); invalidateSession(); }
        selectedAgentRef.current = "";
        setAgentId("");
        setListError(`后端未加载本模式的智能体（${requiredAgentId}），请检查配置并重启后端，再刷新列表。`);
        setListState("missing");
        return;
      }
      selectedAgentRef.current = requiredAgentId;
      setAgentId(requiredAgentId);
      setListError("");
      setListState("ready");
    }).catch((error: unknown) => {
      if (!active) return;
      setListError(error instanceof ApiError ? error.message : "读取智能体列表失败。");
      setListState("error");
    });
    return () => { active = false; controller.abort(); };
  }, [base, userId, revision, requiredAgentId, cancelCurrent, invalidateSession]);

  function selectAgent(id: string) {
    if (pendingRef.current || !agents.some((agent) => agent.agentId === id) || id === agentId) return;
    cancelCurrent();
    invalidateSession();
    selectedAgentRef.current = id;
    setAgentId(id);
  }

  async function send(content: string, retryId?: string) {
    if (!archiveRef.current || !content.trim() || content.length > 4000 || agentId !== requiredAgentId
      || listState !== "ready" || pendingRef.current || pendingDiagramRef.current) return false;
    const bookmarkId = archiveRef.current.activeId;
    // 请求尚未完成时刷新/关闭浏览器，也不能恢复到可能正在被后台写入的 Session。
    // 此处只清除已保存的会话指针，不保存新消息或未渲染的 XML；当前请求仍使用内存里的 sessionRef。
    const beforeRequest = archiveRef.current;
    publishArchive({ ...beforeRequest, bookmarks: beforeRequest.bookmarks.map((item) => item.id === bookmarkId ? { ...item, sessionId: null } : item) });
    pendingRef.current = true;
    const generation = generationRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    const messageId = retryId ?? crypto.randomUUID();
    setExecution({ startedAt: Date.now(), accepted: false, stages: [] });
    if (!retryId) showMessages([...messagesRef.current, { id: messageId, role: "user", content, time: time() }]);
    setFailure(null);
    setPhase(sessionRef.current ? "chatting" : "creating");
    let chatStarted = false;
    let awaitingCanvas = false;
    let outcome: "completed" | "failed" = "failed";
    try {
      let sessionId = sessionRef.current;
      if (!sessionId) {
        // SessionID 只能使用服务端返回值，同一对话后续请求复用这个编号。
        const created = await createSession(base, { agentId, userId }, { signal: controller.signal });
        if (generation !== generationRef.current) return true;
        if (controller.signal.aborted) throw new ApiError("已停止等待。服务端可能仍在执行。", "cancelled");
        sessionId = created.sessionId;
        sessionRef.current = sessionId;
      }
      if (generation !== generationRef.current) return true;
      setPhase("chatting");
      chatStarted = true;
      requestStartedRef.current = true;
      const response = await chatWithProgress(base, { agentId, userId, sessionId, message: content }, (event) => {
        if (generation !== generationRef.current || controller.signal.aborted) return;
        const now = Date.now();
        setExecution((current) => {
          if (!current) return current;
          if (event.kind === "accepted") return { ...current, accepted: true };
          if (event.status === "finished") return { ...current, stages: current.stages.map((stage) =>
            stage.id === event.id && stage.stage === event.stage ? { ...stage, finishedAt: now } : stage) };
          if (current.stages.some((stage) => stage.id === event.id)) return current;
          // 循环每次启动都有独立 ID；并行阶段可以同时显示为执行中。
          return { ...current, stages: [...current.stages.slice(-39), { id: event.id, stage: event.stage, startedAt: now }] };
        });
      }, { signal: controller.signal });
      if (generation !== generationRef.current) return true;
      if (controller.signal.aborted) throw new ApiError("已停止等待。服务端可能仍在执行。", "cancelled");
      // 普通聊天不解释绘图协议；绘图页的 user 类型也仍然显示在 Agent 一侧。
      const reply = mode === "diagram" ? parseDiagramReply(response.content) : { content: response.content, diagram: { kind: "text" as const } };
      const parsed = reply.diagram;
      const id = crypto.randomUUID();
      const completed: ChatMessage[] = [...messagesRef.current, {
        id, role: "agent", content: reply.content, time: time(),
        diagramXml: parsed.kind === "diagram" ? parsed.xml : undefined,
        diagramError: parsed.kind === "invalid" ? parsed.message : undefined,
      }];
      showMessages(completed);
      if (parsed.kind === "diagram") {
        const update = { id, xml: parsed.xml };
        pendingDiagramRef.current = { bookmarkId, generation, diagram: update, messages: completed, sessionId };
        diagramRef.current = update;
        setDiagram(update);
        setIsApplyingDiagram(true);
        awaitingCanvas = true;
      } else if (parsed.kind === "text") {
        commitConversation(bookmarkId, completed, sessionId);
        outcome = "completed";
      }
    } catch (error) {
      if (generation !== generationRef.current) return true;
      // 失败后不复用可能仍在执行的会话，避免下一轮和旧任务同时写同一 Session。
      if (chatStarted) invalidateSession();
      const errorMessage = error instanceof ApiError ? error.message : "请求未完成，请检查服务后手动重试。";
      setFailure({ messageId, content, message: /会话.*(?:不存在|失效)/.test(errorMessage)
        ? `${errorMessage} 本地记录保留；重试将新建服务端会话，不会自动恢复模型的旧上下文。` : errorMessage });
    } finally {
      if (generation === generationRef.current) {
        pendingRef.current = false;
        requestStartedRef.current = false;
        controllerRef.current = null;
        setPhase("idle");
        if (!awaitingCanvas) {
          const finishedAt = Date.now();
          setExecution((current) => current && { ...current, finishedAt, outcome });
        }
      }
    }
    return true;
  }

  function stop() { controllerRef.current?.abort(); }

  return {
    agents, agentId, selectAgent, listState, listError,
    reloadAgents: () => setRevision((current) => current + 1),
    messages, phase, failure, send, stop, resetConversation, execution,
    draftRevision,
    bookmarks: archive?.bookmarks ?? [], activeBookmarkId: archive?.activeId ?? "", bookmarksReady: !!archive,
    selectBookmark, deleteBookmark, storageError, diagram, appliedDiagramId, markDiagramApplied, isApplyingDiagram,
  };
}

export type AgentChatState = ReturnType<typeof useAgentChat>;
