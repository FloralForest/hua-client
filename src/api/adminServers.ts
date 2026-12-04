import type { SshProfile } from "../workspace";
import { isRecord, request, RequestError } from "./request";

export type ServerOverview = SshProfile & { status: 0 | 1 | 2 | 3; ownerId: string | null; ownerName: string | null };

export async function getServerOverview(base: string, signal: AbortSignal): Promise<ServerOverview[]> {
  const data = await request(base, "GET", "/api/v1/admin/servers", { signal });
  if (!Array.isArray(data)) throw new RequestError("protocol", "服务没有返回服务器概览。");
  return data.map((dto: unknown) => {
    if (!isRecord(dto) || typeof dto.connectionId !== "string" || !dto.connectionId
      || typeof dto.connectionName !== "string" || typeof dto.host !== "string" || typeof dto.username !== "string"
      || typeof dto.port !== "number" || !Number.isInteger(dto.port) || dto.port < 1 || dto.port > 65535
      || ![0, 1, 2, 3].includes(dto.status as number)
      || dto.ownerId !== null && typeof dto.ownerId !== "string"
      || dto.ownerName !== null && typeof dto.ownerName !== "string")
      throw new RequestError("protocol", "服务返回的服务器概览格式不正确。");
    // 独立只读类型，绝不把概览混入可连接、可编辑的 ManagedProfile 列表。
    return { id: dto.connectionId, name: dto.connectionName, host: dto.host, port: dto.port,
      username: dto.username, status: dto.status as ServerOverview["status"], ownerId: dto.ownerId, ownerName: dto.ownerName };
  });
}
