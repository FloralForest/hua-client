import { execTerminal } from "./api/sshTerminal";

export type RemoteEntry = { name: string; kind: "directory" | "file" | "other"; size: number | null };
export type RemoteDirectory = { path: string; parent: string | null; entries: RemoteEntry[]; truncated: boolean };

export function shellQuote(value: string) {
  if (value.includes("\0") || value.length > 4096) throw new Error("目录路径无效。");
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

export function directoryCommand(path: string, token: string) {
  if (!/^[a-zA-Z0-9_]{1,80}$/.test(token)) throw new Error("目录请求标识无效。");
  // 子 Shell 内切换目录，不改变用户终端的 cwd；NUL + Base64 保留空格、中文、换行等合法文件名。
  return `printf '\\n${token}\\n'; (if cd -- ${shellQuote(path)}; then printf 'O\\0%s\\0' "$(pwd -P)"; find . -mindepth 1 -maxdepth 1 -printf '%y\\0%s\\0%f\\0' | head -z -n 3003; else printf 'E\\0'; fi) | base64; printf '\\n${token}_END\\n'`;
}

export function parseDirectory(output: string, token: string): RemoteDirectory {
  if (!/^[a-zA-Z0-9_]{1,80}$/.test(token)) throw new Error("目录请求标识无效。");
  const clean = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  // 窄终端可能将标识和 Base64 自动折行；从真正输出的最后一个起始标识读取。
  const marker = (value: string) => new RegExp("(?:^|[\\r\\n])" + value.split("").join("[\\r\\n]*") + "(?=[\\r\\n]|$)", "g");
  const starts = [...clean.matchAll(marker(token))];
  const start = starts[starts.length - 1];
  const from = start ? start.index! + start[0].length : -1;
  const remaining = clean.slice(from);
  const end = marker(token + "_END").exec(remaining);
  if (!start || !end) throw new Error("未读取到目录数据，请确认终端空闲且服务器支持 find 和 base64。");
  let values: string[];
  try {
    const bytes = Uint8Array.from(atob(remaining.slice(0, end.index).replace(/\s/g, "")), (character) => character.charCodeAt(0));
    values = new TextDecoder("utf-8", { fatal: true }).decode(bytes).split("\0");
  } catch { throw new Error("目录数据无法解析，请刷新重试。"); }
  if (values[0] !== "O" || !values[1]?.startsWith("/")) throw new Error("无法读取该目录，请检查路径和读取权限。");
  const path = values[1];
  const items = values.slice(2);
  if (items[items.length - 1] === "") items.pop();
  if (items.length % 3 !== 0) throw new Error("目录数据不完整，请刷新重试。");
  const entries: RemoteEntry[] = [];
  for (let index = 0; index < items.length; index += 3) {
    const [type, bytes, name] = items.slice(index, index + 3);
    if (!name || name === "." || name === ".." || name.includes("/")) throw new Error("服务器返回了无效的文件名。");
    const size = Number(bytes);
    entries.push({ name, kind: type === "d" ? "directory" : type === "f" ? "file" : "other",
      size: Number.isSafeInteger(size) && size >= 0 ? size : null });
  }
  const shown = entries.slice(0, 1000).sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory")
    || a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  return { path, parent: path === "/" ? null : path.slice(0, path.lastIndexOf("/")) || "/", entries: shown, truncated: entries.length > 1000 };
}

export async function readRemoteDirectory(base: string, sessionId: string, path: string, signal: AbortSignal) {
  const token = "__HUA_FILES_" + crypto.randomUUID().replace(/-/g, "") + "__";
  return parseDirectory(await execTerminal(base, sessionId, directoryCommand(path, token), signal), token);
}
