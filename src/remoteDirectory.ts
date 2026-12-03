import { isRecord, request } from "./api/request";

export type RemoteEntry = { name: string; kind: "directory" | "file" | "other"; size: number | null };
export type RemoteDirectory = { path: string; parent: string | null; entries: RemoteEntry[]; truncated: boolean };

export function parseRemoteDirectory(data: unknown): RemoteDirectory {
  if (!isRecord(data) || typeof data.path !== "string" || !data.path.startsWith("/") || data.path.includes("\0")
    || !(data.parent === null || typeof data.parent === "string" && data.parent.startsWith("/"))
    || !Array.isArray(data.entries) || data.entries.length > 1000 || typeof data.truncated !== "boolean") {
    throw new Error("服务返回的目录格式不正确。");
  }
  const entries = data.entries.map((item): RemoteEntry => {
    if (!isRecord(item) || typeof item.name !== "string" || !item.name || [".", ".."].includes(item.name)
      || item.name.includes("/") || item.name.includes("\0")
      || typeof item.kind !== "string" || !["directory", "file", "other"].includes(item.kind)
      || !(item.size === null || typeof item.size === "number" && Number.isSafeInteger(item.size) && item.size >= 0)) {
      throw new Error("服务返回的文件信息不正确。");
    }
    // 显式选取目录展示字段，不将服务意外返回的配置或凭据带入页面状态。
    return { name: item.name, kind: item.kind as RemoteEntry["kind"], size: item.size as number | null };
  }).sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory")
    || a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  return { path: data.path, parent: data.parent as string | null, entries, truncated: data.truncated };
}

export async function readRemoteDirectory(base: string, connectionId: string, path: string, signal: AbortSignal) {
  if (!path || path.length > 4096 || path.includes("\0")) throw new Error("目录路径无效。");
  const data = await request(base, "GET", "/api/v1/ssh/files", { query: { connectionId, path }, signal, timeout: 12_000 });
  return parseRemoteDirectory(data);
}

/** 只在当前连接组件内存中缓存；重连/换服务器会销毁，不写浏览器持久存储。 */
export class DirectoryCache {
  private readonly cached = new Map<string, { directory: RemoteDirectory; expires: number }>();
  private readonly pending = new Map<string, Promise<RemoteDirectory>>();
  private generation = 0;

  constructor(private readonly fetch: (path: string) => Promise<RemoteDirectory>, private readonly ttlMs = 30_000) {}

  load(path: string, force = false): Promise<RemoteDirectory> {
    const cached = this.cached.get(path);
    if (!force && cached && cached.expires > Date.now()) {
      this.cached.delete(path);
      this.cached.set(path, cached);
      return Promise.resolve(cached.directory);
    }
    const pending = this.pending.get(path);
    if (pending) return pending;
    const generation = this.generation;
    const flight = this.fetch(path).then((directory) => {
      if (this.generation === generation) {
        const entry = { directory, expires: Date.now() + this.ttlMs };
        // '.' 与绝对主目录是同一份数据；刷新其中一个入口也更新已有别名，避免回首页看到旧列表。
        for (const [alias, previous] of this.cached) {
          if (previous.directory.path === directory.path) this.cached.set(alias, entry);
        }
        this.cached.set(path, entry);
        this.cached.set(directory.path, entry);
        while (this.cached.size > 40) this.cached.delete(this.cached.keys().next().value!);
      }
      return directory;
    }).finally(() => { if (this.pending.get(path) === flight) this.pending.delete(path); });
    this.pending.set(path, flight);
    return flight;
  }

  prefetch(path: string) {
    // 意图预取最多一条在途请求，前台点击复用同一个 Promise，避免一次悬停放大成多次查询。
    if (!this.pending.size) void this.load(path).catch(() => {});
  }

  clear() { this.generation++; this.cached.clear(); this.pending.clear(); }
}
