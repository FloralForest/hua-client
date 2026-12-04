import type { DiskIo, ServerDetails } from "../api/serverDetails";

export const DETAILS_INTERVAL = 5000;
export const IO_HISTORY_LIMIT = 60;
export type IoRates = { read: number | null; write: number | null; readIops: number | null; writeIops: number | null };
export type IoSample = { sampledAt: number; uptimeSeconds: number; disks: DiskIo[]; rates: Record<string, IoRates> };

export function appendIoSample(previous: IoSample[], snapshot: ServerDetails): IoSample[] {
  let history = previous;
  const last = history[history.length - 1];
  if (last && (snapshot.uptimeSeconds < last.uptimeSeconds || snapshot.sampledAt <= last.sampledAt)) history = [];
  const before = history[history.length - 1];
  const elapsed = before ? snapshot.uptimeSeconds - before.uptimeSeconds : 0;
  const rates = Object.fromEntries(snapshot.disks.map((disk) => {
    const old = before?.disks.find((item) => item.name === disk.name);
    // 扇区在后端统一转成字节；这里按真实时间差求速率，不假定每次恰好间隔五秒。
    const delta = (field: keyof Omit<DiskIo, "name">) => old && elapsed > 0 && elapsed <= 120 && disk[field] >= old[field]
      ? (disk[field] - old[field]) / elapsed : null;
    return [disk.name, { read: delta("readBytes"), write: delta("writtenBytes"), readIops: delta("readOperations"), writeIops: delta("writeOperations") }];
  }));
  return [...history.slice(-(IO_HISTORY_LIMIT - 1)), { sampledAt: snapshot.sampledAt, uptimeSeconds: snapshot.uptimeSeconds, disks: snapshot.disks, rates }];
}
