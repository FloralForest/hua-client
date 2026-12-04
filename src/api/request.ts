import { defaultAgentUrl } from "../workspace";
import { authFetch } from "../auth/session";

type ErrorKind = "network" | "timeout" | "http" | "protocol" | "business";

export class RequestError extends Error {
  constructor(readonly kind: ErrorKind, message: string) {
    super(message);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type Options = { body?: unknown; query?: Record<string, string>; signal?: AbortSignal; timeout?: number; keepalive?: boolean };

export const apiOrigin = (base: string) => import.meta.env.DEV && base === defaultAgentUrl ? "" : base;

export async function request(base: string, method: "GET" | "POST", path: string, options: Options = {}): Promise<unknown> {
  // 只代理开发态默认地址；自定义地址和打包后的客户端直接连接所配置的服务。
  const origin = apiOrigin(base);
  const query = options.query ? "?" + new URLSearchParams(options.query) : "";
  const controller = new AbortController();
  const cancel = () => controller.abort();
  options.signal?.addEventListener("abort", cancel, { once: true });
  if (options.signal?.aborted) cancel();
  let timedOut = false;
  const timer = window.setTimeout(() => { timedOut = true; cancel(); }, options.timeout ?? 15_000);
  try {
    const response = await authFetch(`${origin}${path}${query}`, {
      method, signal: controller.signal, redirect: "error", cache: "no-store", keepalive: options.keepalive,
      headers: options.body === undefined ? { Accept: "application/json" } : {
        Accept: "application/json", "Content-Type": "application/json",
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    if (!response.ok) {
      const hint = response.status === 404 ? "请确认服务地址、后端版本和 dev 配置。" : "请检查服务是否启动及后端日志。";
      throw new RequestError("http", `服务请求失败（HTTP ${response.status}）。${hint}`);
    }
    let payload: unknown;
    try { payload = await response.json(); }
    catch (cause) {
      if (controller.signal.aborted) throw cause;
      throw new RequestError("protocol", "服务没有返回有效的 JSON，请检查服务地址。");
    }
    if (!isRecord(payload) || typeof payload.code !== "string") {
      throw new RequestError("protocol", "服务响应格式不正确。");
    }
    if (payload.code !== "0000") {
      throw new RequestError("business", typeof payload.info === "string" && payload.info.trim()
        ? payload.info.slice(0, 240) : "后端未完成操作，请检查服务日志。");
    }
    return payload.data;
  } catch (cause) {
    if (cause instanceof RequestError || options.signal?.aborted) throw cause;
    if (timedOut) throw new RequestError("timeout", method === "POST"
      ? "请求超时，服务端可能已执行。请刷新确认后再重试。" : "查询超时，请重试。");
    throw new RequestError("network", "无法连接后端服务，请检查服务地址、网络和跨域配置。");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
  }
}
