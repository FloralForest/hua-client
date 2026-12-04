import { API_CONFIG, DRAWING_AGENT_ID } from "../config";
import { apiOrigin } from "../../api/request";
import { authFetch } from "../../auth/session";
import { CHAT_STAGES } from "../types/api";
import type { AgentConfig, ApiResponse, ChatProgressEvent, ChatRequest, ChatResponse, CreateSessionRequest, CreateSessionResponse } from "../types/api";

type ErrorKind = "network" | "http" | "protocol" | "business" | "timeout" | "cancelled";
type RequestOptions = { signal?: AbortSignal; timeoutMs?: number };
type RegisterBodyCancel = (cancel: () => void) => void;

export class ApiError extends Error {
  constructor(message: string, public readonly kind: ErrorKind, public readonly code = "") {
    super(message);
    this.name = "ApiError";
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function requiredText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function publicError(value: unknown) {
  if (!requiredText(value) || /sk-|api[\s_-]?key|bearer |jdbc:|Exception|[?&](?:ak|key)=/i.test(value)) return "服务处理失败，请检查服务端配置。";
  return value.slice(0, 240);
}

/** 超时覆盖读取响应体；不自动重试 POST，避免重复模型费用和工具操作。 */
async function withResponse<T>(base: string, path: string, body: unknown, options: RequestOptions, consume: (response: Response, registerBodyCancel: RegisterBodyCancel) => Promise<T>, accept = "application/json"): Promise<T> {
  const controller = new AbortController();
  let abortError: ApiError | undefined;
  let cancelBody: (() => void) | undefined;
  const abort = (error: ApiError) => {
    if (abortError) return;
    abortError = error;
    // 已有流式读取器时只取消读端，避免同时触发 fetch 中止和读端清理。
    if (cancelBody) cancelBody();
    else controller.abort(error);
  };
  const cancel = () => abort(new ApiError("已停止等待。服务端可能仍在执行。", "cancelled"));
  if (options.signal?.aborted) throw new ApiError("已停止等待。服务端可能仍在执行。", "cancelled");
  options.signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(
    () => abort(new ApiError("请求超时。服务端可能已执行，请确认后再手动重试。", "timeout")),
    options.timeoutMs ?? API_CONFIG.timeoutMs,
  );
  try {
    const response = await authFetch(`${apiOrigin(base)}${path}`, {
      method: body === undefined ? "GET" : "POST",
      // 与现有工作台一致，不引入演示登录 Cookie，也不跨域携带凭据。
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
      headers: body === undefined ? { Accept: accept } : { Accept: accept, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (abortError) throw abortError;
    if (!response.ok) throw new ApiError(`请求失败（HTTP ${response.status}）。`, "http", String(response.status));
    const result = await consume(response, (cancel) => { cancelBody = cancel; });
    if (abortError) throw abortError;
    return result;
  } catch (error) {
    if (abortError) throw abortError;
    if (error instanceof ApiError) throw error;
    throw new ApiError("无法连接服务，请检查 API 地址、网络、跨域及 HTTP/HTTPS 配置。", "network");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
  }
}

async function requestJson<T>(base: string, path: string, body: unknown, options: RequestOptions, decode: (value: unknown) => T) {
  return withResponse(base, path, body, options, async (response) => {
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new ApiError("服务返回的不是有效 JSON。", "protocol"); }
    if (!isObject(payload) || typeof payload.code !== "string") throw new ApiError("接口响应缺少业务状态码。", "protocol");
    const envelope = payload as unknown as ApiResponse<unknown>;
    // HTTP 200 不代表业务成功；只有字符串 0000 是 Controller 定义的成功码。
    if (envelope.code !== "0000") throw new ApiError(publicError(envelope.info), "business", envelope.code);
    return decode(envelope.data);
  });
}

export function queryAgents(base: string, options: RequestOptions = {}): Promise<AgentConfig[]> {
  return requestJson(base, API_CONFIG.paths.agents, undefined, options, (data) => {
    if (!Array.isArray(data)) throw new ApiError("智能体列表格式错误。", "protocol");
    const seen = new Set<string>();
    return data.map((item: unknown) => {
      if (!isObject(item) || !requiredText(item.agentId) || !requiredText(item.agentName) || seen.has(item.agentId)) throw new ApiError("智能体列表包含无效或重复编号。", "protocol");
      seen.add(item.agentId);
      return { agentId: item.agentId, agentName: item.agentName, agentDesc: typeof item.agentDesc === "string" ? item.agentDesc : "" };
    });
  });
}

export function createSession(base: string, request: CreateSessionRequest, options: RequestOptions = {}): Promise<CreateSessionResponse> {
  return requestJson(base, API_CONFIG.paths.createSession, { agentId: request.agentId, userId: request.userId }, options, (data) => {
    if (!isObject(data) || !requiredText(data.sessionId)) throw new ApiError("服务未返回有效的 SessionID。", "protocol");
    return { sessionId: data.sessionId };
  });
}

function chatBody(request: ChatRequest): ChatRequest {
  return { agentId: request.agentId, userId: request.userId, sessionId: request.sessionId, message: request.message };
}

export function chat(base: string, request: ChatRequest, options: RequestOptions = {}): Promise<ChatResponse> {
  const timeoutMs = options.timeoutMs ?? (request.agentId === DRAWING_AGENT_ID ? API_CONFIG.diagramChatTimeoutMs : undefined);
  return requestJson(base, API_CONFIG.paths.chat, chatBody(request), { ...options, timeoutMs }, (data) => {
    if (!isObject(data) || !requiredText(data.content)) throw new ApiError("模型未返回可显示的内容。", "protocol");
    return { content: data.content };
  });
}

/** 一次请求同时消费进度和最终结果，不并行调用 /chat，也不在断流时自动重发。 */
export async function chatWithProgress(base: string, request: ChatRequest, onProgress: (event: ChatProgressEvent) => void, options: RequestOptions = {}): Promise<ChatResponse> {
  const timeoutMs = options.timeoutMs ?? (request.agentId === DRAWING_AGENT_ID ? API_CONFIG.diagramChatTimeoutMs : undefined);
  try {
    return await withResponse(base, API_CONFIG.paths.chatProgress, chatBody(request), { ...options, timeoutMs }, async (response, registerBodyCancel) => {
      if (!response.body || !/^application\/x-ndjson(?:;|$)/i.test(response.headers.get("Content-Type") ?? "")) {
        throw new ApiError("服务未返回进度流，请确认前后端版本一致。", "protocol");
      }
      const reader = response.body.getReader();
      let readerCancelled = false;
      function cancelReader() {
        if (readerCancelled) return;
        readerCancelled = true;
        void reader.cancel().catch(() => {});
      }
      registerBodyCancel(cancelReader);
      const decoder = new TextDecoder();
      let buffer = "";
      let accepted = false;
      function decodeLine(line: string): ChatResponse | undefined {
        if (!line.trim()) return;
        let value: unknown;
        try { value = JSON.parse(line); }
        catch { throw new ApiError("服务返回的进度格式无效。", "protocol"); }
        if (isObject(value)) {
          if (value.kind === "error") {
            if (value.code === "session_expired") throw new ApiError("会话不存在或已失效，请新建对话。", "business", "0002");
            if (value.code === "empty_reply") throw new ApiError("模型未返回可显示的内容。", "business");
            throw new ApiError("服务执行失败，请检查后端日志。", "business");
          }
          if (!accepted && value.kind === "accepted") {
            accepted = true;
            onProgress({ kind: "accepted" });
            return;
          }
          if (accepted && value.kind === "result" && requiredText(value.content)) return { content: value.content };
          if (accepted && value.kind === "stage" && typeof value.id === "number" && Number.isSafeInteger(value.id) && value.id > 0
            && typeof value.stage === "string" && Object.prototype.hasOwnProperty.call(CHAT_STAGES, value.stage)
            && (value.status === "running" || value.status === "finished")) {
            // 只读取公开字段，服务端多送的内容不会进入组件。
            onProgress({ kind: "stage", id: value.id, stage: value.stage as keyof typeof CHAT_STAGES, status: value.status });
            return;
          }
        }
        throw new ApiError("服务返回了无法识别的进度事件。", "protocol");
      }
      try {
        for (;;) {
          const { done, value } = await reader.read();
          buffer += decoder.decode(value, { stream: !done });
          let newline: number;
          while ((newline = buffer.indexOf("\n")) !== -1) {
            if (newline > 8_000_000) throw new ApiError("进度消息超过大小限制。", "protocol");
            const result = decodeLine(buffer.slice(0, newline));
            buffer = buffer.slice(newline + 1);
            if (result) return result;
          }
          if (buffer.length > 8_000_000) throw new ApiError("进度消息超过大小限制。", "protocol");
          if (done) {
            const result = decodeLine(buffer);
            if (result) return result;
            throw new ApiError("进度连接已结束，但未收到最终结果。请确认服务状态后再手动重试。", "protocol");
          }
        }
      } finally {
        // 结果、异常和取消都释放读端，不留下挂起连接。
        cancelReader();
        reader.releaseLock();
      }
    // POST 请求体仍是 JSON；Accept 必须匹配 Spring 进度接口的 NDJSON 返回格式。
    }, "application/x-ndjson");
  } catch (error) {
    if (error instanceof ApiError && error.kind === "http" && error.code === "404") {
      throw new ApiError("后端缺少进度接口，请重新启动新版 Java 服务。", "http", "404");
    }
    throw error;
  }
}

/** Controller 的原始流没有 SSE/NDJSON 边界；这里只提供原始文本消费，不把网络块当作完整事件。页面默认不用它。 */
export function chatStream(base: string, request: ChatRequest, onChunk: (text: string) => void, options: RequestOptions = {}): Promise<void> {
  return withResponse(base, API_CONFIG.paths.chatStream, chatBody(request), options, async (response) => {
    if (!response.body) throw new ApiError("服务未提供流式响应体。", "protocol");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (text) onChunk(text);
      }
      const remaining = decoder.decode();
      if (remaining) onChunk(remaining);
    } finally { reader.releaseLock(); }
  });
}
