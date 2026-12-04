import type { ServerMetrics } from "../api/serverMetrics";

export const HISTORY_LIMIT = 120;
export const HOST_LIMIT = 8;
export type MetricsSample = ServerMetrics & { rates: Record<string, { received: number | null; transmitted: number | null }> };

export function appendSample(previous: MetricsSample[], snapshot: ServerMetrics): MetricsSample[] {
  let history = previous;
  const last = history[history.length - 1];
  // 远端重启、时钟倒退时断开旧曲线，不能把计数器归零显示成负速率。
  if (last && (snapshot.uptimeSeconds < last.uptimeSeconds || snapshot.sampledAt <= last.sampledAt)) history = [];
  const before = history[history.length - 1];
  const seconds = before ? snapshot.uptimeSeconds - before.uptimeSeconds : 0;
  const rates = Object.fromEntries(snapshot.networks.map((item) => {
    const old = before?.networks.find((network) => network.name === item.name);
    const valid = !!old && seconds > 0 && seconds <= 120;
    return [item.name, {
      received: valid && item.receivedBytes >= old.receivedBytes ? (item.receivedBytes - old.receivedBytes) / seconds : null,
      transmitted: valid && item.transmittedBytes >= old.transmittedBytes ? (item.transmittedBytes - old.transmittedBytes) / seconds : null,
    }];
  }));
  return [...history.slice(-(HISTORY_LIMIT - 1)), { ...snapshot, rates }];
}

export function bytes(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (!value) return "0 B";
  const unit = Math.min(4, Math.max(0, Math.floor(Math.log(value) / Math.log(1024))));
  return `${(value / 1024 ** unit).toFixed(unit ? 1 : 0)} ${["B", "KiB", "MiB", "GiB", "TiB"][unit]}`;
}

export const percent = (value: number | null | undefined) => value == null ? "—" : `${value.toFixed(1)}%`;
export const time = (value: number) => new Date(value).toLocaleTimeString("zh-CN", { hour12: false });
export function uptime(seconds: number) {
  const days = Math.floor(seconds / 86400), hours = Math.floor(seconds % 86400 / 3600), minutes = Math.floor(seconds % 3600 / 60);
  return `${days ? `${days} 天 ` : ""}${hours} 小时 ${minutes} 分钟`;
}
