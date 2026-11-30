import type { SshProfile } from "../workspace";
import { isRecord, request, RequestError } from "./request";

export const AuthType = { PASSWORD: 1, PRIVATE_KEY: 2 } as const;
export const ConnectionStatus = { DISCONNECTED: 0, CONNECTED: 1, CONNECTING: 2, FAILED: 3 } as const;
export const sshStatusText = ["未连接", "已连接", "连接中", "连接失败"] as const;

export type AdvancedOptions = {
  connectTimeout: number;
  keepaliveInterval: number;
  startupCommand: string;
  compression: boolean;
  strictHostKeyCheck: boolean;
};

export const defaultAdvanced: AdvancedOptions = {
  connectTimeout: 10, keepaliveInterval: 60, startupCommand: "", compression: false, strictHostKeyCheck: true,
};

export type ManagedProfile = SshProfile & { authType: 1 | 2; status: 0 | 1 | 2 | 3 };
export type ConnectionDetail = ManagedProfile & AdvancedOptions;
export type SshConnectionPayload = AdvancedOptions & {
  connectionId?: string;
  connectionName: string;
  host: string;
  port: number;
  username: string;
  authType: ManagedProfile["authType"];
  password?: string;
  privateKey?: string;
};

const path = "/api/v1/ssh/";

function summary(dto: unknown): ManagedProfile {
  if (!isRecord(dto) || typeof dto.connectionId !== "string" || !dto.connectionId
    || typeof dto.connectionName !== "string" || typeof dto.host !== "string" || typeof dto.username !== "string"
    || typeof dto.port !== "number" || !Number.isInteger(dto.port) || dto.port < 1 || dto.port > 65535
    || (dto.authType !== 1 && dto.authType !== 2)
    || (dto.status !== 0 && dto.status !== 1 && dto.status !== 2 && dto.status !== 3)) {
    throw new RequestError("protocol", "服务返回的 SSH 连接格式不正确。");
  }
  // 显式挑选字段，避免服务端意外返回的敏感数据混入前端状态。
  return { id: dto.connectionId, name: dto.connectionName, host: dto.host, port: dto.port,
    username: dto.username, authType: dto.authType, status: dto.status };
}

export async function getConnectionList(base: string, signal?: AbortSignal, timeout?: number) {
  const data = await request(base, "GET", path + "connection_list", { signal, timeout });
  if (!Array.isArray(data)) throw new RequestError("protocol", "服务没有返回 SSH 连接列表。");
  return data.map(summary);
}

export async function getConnection(base: string, connectionId: string, signal: AbortSignal): Promise<ConnectionDetail> {
  const data = await request(base, "GET", path + "get_connection", { query: { connectionId }, signal });
  const profile = summary(data);
  const dto = data as Record<string, unknown>;
  return { ...profile,
    connectTimeout: typeof dto.connectTimeout === "number" ? dto.connectTimeout : defaultAdvanced.connectTimeout,
    keepaliveInterval: typeof dto.keepaliveInterval === "number" ? dto.keepaliveInterval : defaultAdvanced.keepaliveInterval,
    startupCommand: typeof dto.startupCommand === "string" ? dto.startupCommand : "",
    compression: dto.compression === true,
    strictHostKeyCheck: dto.strictHostKeyCheck !== false,
  };
}

export async function saveConnection(base: string, body: SshConnectionPayload) {
  const endpoint = body.connectionId ? "update_connection" : "create_connection";
  return summary(await request(base, "POST", path + endpoint, { body }));
}

export function deleteConnection(base: string, connectionId: string) {
  return request(base, "POST", path + "delete_connection", { query: { connectionId } });
}

export function setConnected(base: string, connectionId: string, connected: boolean) {
  return request(base, "POST", path + (connected ? "connect" : "disconnect"), {
    query: { connectionId }, timeout: connected ? 75_000 : 15_000,
  });
}
