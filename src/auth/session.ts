import { defaultAgentUrl, readAgentUrl } from "../workspace";
import { setAccountScope } from "./identity";

export type Account = { id: string; username: string; role: "ADMIN" | "USER" };
type Session = { user: Account | null; csrfToken: string; csrfHeader: string };
let csrfToken = "", csrfHeader = "X-CSRF-TOKEN", revision = 0;
const flights = new Set<AbortController>();
export const authOrigin = (base: string) => import.meta.env.DEV && base === defaultAgentUrl ? "" : base;
export function resetSession(base: string, user?: Account | null) {
  revision++;
  for (const controller of flights) controller.abort();
  flights.clear();
  setAccountScope(base, user?.id);
}
export async function authFetch(url: string, options: RequestInit = {}) {
  const generation = revision;
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) controller.abort();
  flights.add(controller);
  const headers = new Headers(options.headers);
  if (!/^(GET|HEAD|OPTIONS)$/i.test(options.method ?? "GET") && csrfToken) headers.set(csrfHeader, csrfToken);
  try {
    const response = await fetch(url, { ...options, headers, credentials: "include", signal: controller.signal });
    if (generation !== revision) throw new DOMException("账号已切换", "AbortError");
    if (response.status === 401) window.dispatchEvent(new Event("huassh:auth-expired"));
    return response;
  } finally { flights.delete(controller); options.signal?.removeEventListener("abort", abort); }
}
export async function authRequest(path: string, body?: unknown, base = readAgentUrl()) {
  const response = await authFetch(authOrigin(base) + path, { method: body === undefined ? "GET" : "POST",
    cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) {
    const text = response.status === 401 ? "账号或密码错误，或登录已失效" : response.status === 409 ? "账号已存在"
      : response.status === 429 ? "操作过于频繁，请稍后再试" : response.status === 403 ? "无权操作或登录校验失效，请重新进入" : "操作失败，请检查后端服务";
    throw new Error(text);
  }
  const value = await response.json();
  if (value.code !== "0000") throw new Error("后端未完成操作");
  return value.data;
}
export async function loadSession(base: string): Promise<Session> {
  const value = await authRequest("/api/v1/auth/session", undefined, base);
  if (!value || typeof value.csrfToken !== "string" || value.csrfHeader !== "X-CSRF-TOKEN"
    || value.user !== null && (typeof value.user?.id !== "string" || typeof value.user?.username !== "string" || !["ADMIN", "USER"].includes(value.user?.role)))
    throw new Error("登录服务版本不匹配，请更新并重启后端");
  return value;
}
export function updateSessionToken(value: Session) {
  csrfToken = value.csrfToken; csrfHeader = value.csrfHeader;
}
export function applySession(base: string, value: Session) {
  updateSessionToken(value);
  resetSession(base, value.user);
}
