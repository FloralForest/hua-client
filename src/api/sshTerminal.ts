import { isRecord, request, RequestError } from "./request";

const path = "/api/v1/ssh/terminal/";
export type TerminalSize = { cols: number; rows: number };

export async function openTerminal(base: string, connectionId: string, size: TerminalSize) {
  const data = await request(base, "POST", path + "open", { body: { connectionId, ...size } });
  if (!isRecord(data) || typeof data.sessionId !== "string" || !data.sessionId
    || data.connectionId !== connectionId || typeof data.initialOutput !== "string") {
    throw new RequestError("protocol", "服务返回的终端会话格式不正确。");
  }
  return { sessionId: data.sessionId, initialOutput: data.initialOutput };
}

export async function readTerminal(base: string, sessionId: string, signal: AbortSignal) {
  const data = await request(base, "GET", path + "read", { query: { sessionId }, signal });
  if (!isRecord(data) || typeof data.output !== "string" || typeof data.closed !== "boolean") {
    throw new RequestError("protocol", "终端响应格式不正确，请更新并重启 HuaSSH 后端。");
  }
  return { output: data.output, closed: data.closed };
}

export async function writeTerminal(base: string, sessionId: string, input: string, signal: AbortSignal) {
  await request(base, "POST", path + "write", { body: { sessionId, input }, signal });
}

export async function resizeTerminal(base: string, sessionId: string, size: TerminalSize, signal: AbortSignal) {
  await request(base, "POST", path + "resize", { body: { sessionId, ...size }, signal });
}

export async function closeTerminal(base: string, sessionId: string, keepalive = false) {
  await request(base, "POST", path + "close", { query: { sessionId }, keepalive });
}

export async function execTerminal(base: string, sessionId: string, command: string, signal: AbortSignal) {
  const data = await request(base, "POST", path + "exec", { body: { sessionId, command }, signal, timeout: 45_000 });
  if (!isRecord(data) || typeof data.output !== "string") throw new RequestError("protocol", "终端没有返回有效的命令输出。");
  return data.output;
}
