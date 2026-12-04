import { isRecord, request, RequestError } from "./request";

export type MemoryMetrics = { totalBytes: number; usedBytes: number };
export type DiskMetrics = MemoryMetrics & { availableBytes: number; usagePercent: number };
export type NetworkMetrics = { name: string; receivedBytes: number; transmittedBytes: number };
export type ServerMetrics = {
  sampledAt: number; hostname: string; system: string; cpuCores: number; cpuUsage: number | null;
  memory: MemoryMetrics; swap: MemoryMetrics; disk: DiskMetrics | null;
  loadAverage: number[]; uptimeSeconds: number; networks: NetworkMetrics[];
};

function invalid(): never { throw new RequestError("protocol", "服务返回的监控数据格式不正确。"); }
const counter = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0
  && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);

function memory(value: unknown): MemoryMetrics {
  if (!isRecord(value) || !counter(value.totalBytes) || !counter(value.usedBytes) || value.usedBytes > value.totalBytes) invalid();
  return { totalBytes: value.totalBytes, usedBytes: value.usedBytes };
}

export async function getServerMetrics(base: string, connectionId: string, signal: AbortSignal): Promise<ServerMetrics> {
  const data = await request(base, "GET", "/api/v1/ssh/metrics", { query: { connectionId }, signal, timeout: 12_000 });
  if (!isRecord(data) || !counter(data.sampledAt) || !text(data.hostname, 253) || !text(data.system, 160)
    || !counter(data.cpuCores) || data.cpuCores < 1 || data.cpuCores > 65536
    || (data.cpuUsage !== null && (!number(data.cpuUsage) || data.cpuUsage > 100))
    || !number(data.uptimeSeconds) || !Array.isArray(data.loadAverage) || data.loadAverage.length !== 3
    || !data.loadAverage.every(number) || !Array.isArray(data.networks) || data.networks.length > 64) invalid();
  let disk: DiskMetrics | null = null;
  if (data.disk !== null) {
    const raw = data.disk;
    const used = memory(raw);
    if (!isRecord(raw) || !used.totalBytes || !counter(raw.availableBytes) || raw.availableBytes > used.totalBytes
      || !number(raw.usagePercent) || raw.usagePercent > 100) invalid();
    disk = { ...used, availableBytes: raw.availableBytes, usagePercent: raw.usagePercent };
  }
  const names = new Set<string>();
  const networks = data.networks.map((item: unknown): NetworkMetrics => {
    if (!isRecord(item) || !text(item.name, 64) || names.has(item.name) || !counter(item.receivedBytes) || !counter(item.transmittedBytes)) invalid();
    names.add(item.name);
    return { name: item.name, receivedBytes: item.receivedBytes, transmittedBytes: item.transmittedBytes };
  });
  // 只构造图表需要的字段，后端意外附带的密码、私钥或内部配置不会进入前端状态。
  const ram = memory(data.memory);
  if (!ram.totalBytes) invalid();
  return { sampledAt: data.sampledAt, hostname: data.hostname, system: data.system, cpuCores: data.cpuCores,
    cpuUsage: data.cpuUsage, memory: ram, swap: memory(data.swap), disk,
    loadAverage: [...data.loadAverage], uptimeSeconds: data.uptimeSeconds, networks };
}
