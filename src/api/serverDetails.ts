import { isRecord, request, RequestError } from "./request";
import type { DiskMetrics } from "./serverMetrics";

export type MountMetrics = { mountPoint: string; fileSystem: string; space: DiskMetrics | null; inodes: { total: number; used: number; usagePercent: number } | null };
export type DiskIo = { name: string; readBytes: number; writtenBytes: number; readOperations: number; writeOperations: number };
export type ProcessMetrics = { pid: number; name: string; cpuPercent: number | null; memoryBytes: number };
export type ServerDetails = { sampledAt: number; uptimeSeconds: number; mounts: MountMetrics[]; mountsTruncated: boolean; disks: DiskIo[];
  cpuProcesses: ProcessMetrics[]; memoryProcesses: ProcessMetrics[]; visibleProcesses: number; processesTruncated: boolean; warnings: string[] };

const counter = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const text = (value: unknown, limit: number): value is string => typeof value === "string" && value.length > 0 && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
function invalid(): never { throw new RequestError("protocol", "服务返回的扩展监控数据格式不正确。"); }

function processes(value: unknown): ProcessMetrics[] {
  if (!Array.isArray(value) || value.length > 10) invalid();
  const ids = new Set<number>();
  return value.map((item: unknown) => {
    if (!isRecord(item) || !counter(item.pid) || !item.pid || ids.has(item.pid) || !text(item.name, 256) || !counter(item.memoryBytes)
      || item.cpuPercent !== null && (!number(item.cpuPercent) || item.cpuPercent > 6553600)) invalid();
    ids.add(item.pid);
    // 只保留四个公开字段，绝不把 commandLine、environ 等意外字段存入页面状态。
    return { pid: item.pid, name: item.name, cpuPercent: item.cpuPercent, memoryBytes: item.memoryBytes };
  });
}

export async function getServerDetails(base: string, connectionId: string, signal: AbortSignal): Promise<ServerDetails> {
  const data = await request(base, "GET", "/api/v1/ssh/metrics/details", { query: { connectionId }, signal, timeout: 12_000 });
  if (!isRecord(data) || !counter(data.sampledAt) || !number(data.uptimeSeconds) || !Array.isArray(data.mounts) || data.mounts.length > 64
    || typeof data.mountsTruncated !== "boolean" || !Array.isArray(data.disks) || data.disks.length > 64
    || !counter(data.visibleProcesses) || data.visibleProcesses > 1024 || typeof data.processesTruncated !== "boolean"
    || !Array.isArray(data.warnings) || data.warnings.length > 10 || !data.warnings.every((item) => text(item, 240))) invalid();
  const paths = new Set<string>();
  const mounts = data.mounts.map((item: unknown): MountMetrics => {
    if (!isRecord(item) || !text(item.mountPoint, 8192) || !item.mountPoint.startsWith("/") || paths.has(item.mountPoint) || !text(item.fileSystem, 64)) invalid();
    paths.add(item.mountPoint);
    let space: DiskMetrics | null = null;
    if (item.space !== null) {
      const value = item.space;
      if (!isRecord(value) || !counter(value.totalBytes) || !value.totalBytes || !counter(value.usedBytes) || !counter(value.availableBytes)
        || value.usedBytes > value.totalBytes || value.availableBytes > value.totalBytes || !number(value.usagePercent) || value.usagePercent > 100) invalid();
      space = { totalBytes: value.totalBytes, usedBytes: value.usedBytes, availableBytes: value.availableBytes, usagePercent: value.usagePercent };
    }
    let inodes: MountMetrics["inodes"] = null;
    if (item.inodes !== null) {
      const value = item.inodes;
      if (!isRecord(value) || !counter(value.total) || !counter(value.used) || value.used > value.total || !number(value.usagePercent) || value.usagePercent > 100) invalid();
      inodes = { total: value.total, used: value.used, usagePercent: value.usagePercent };
    }
    return { mountPoint: item.mountPoint, fileSystem: item.fileSystem, space, inodes };
  });
  const names = new Set<string>();
  const disks = data.disks.map((item: unknown): DiskIo => {
    if (!isRecord(item) || !text(item.name, 64) || names.has(item.name) || !counter(item.readBytes) || !counter(item.writtenBytes)
      || !counter(item.readOperations) || !counter(item.writeOperations)) invalid();
    names.add(item.name);
    return { name: item.name, readBytes: item.readBytes, writtenBytes: item.writtenBytes, readOperations: item.readOperations, writeOperations: item.writeOperations };
  });
  return { sampledAt: data.sampledAt, uptimeSeconds: data.uptimeSeconds, mounts, mountsTruncated: data.mountsTruncated, disks,
    cpuProcesses: processes(data.cpuProcesses), memoryProcesses: processes(data.memoryProcesses), visibleProcesses: data.visibleProcesses,
    processesTruncated: data.processesTruncated, warnings: [...data.warnings] };
}
