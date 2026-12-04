import { isRecord } from "./api/request";
import { accountKey } from "./auth/identity";

export const terminalRestoreKey = "huassh:terminal-restore:v1";
export type TerminalRestoreTarget = { base: string; profileId: string };

// 只保存本标签页打开过的服务器指针，不保存 Shell ID、命令、输出或凭据。
export function rememberTerminal(target: TerminalRestoreTarget) {
  try { sessionStorage.setItem(accountKey(terminalRestoreKey), JSON.stringify(target)); } catch { /* 无存储权限时仍可手动打开。 */ }
}
export function forgetTerminal(target?: TerminalRestoreTarget) {
  try {
    const value = readTerminal();
    if (!target || value?.base === target.base && value.profileId === target.profileId) sessionStorage.removeItem(accountKey(terminalRestoreKey));
  } catch { /* 不影响显式关闭。 */ }
}
function readTerminal(): TerminalRestoreTarget | undefined {
  try {
    const raw = sessionStorage.getItem(accountKey(terminalRestoreKey));
    if (!raw || raw.length > 2400) return;
    const value: unknown = JSON.parse(raw);
    if (isRecord(value) && typeof value.base === "string" && /^https?:\/\//.test(value.base) && value.base.length <= 2048
      && typeof value.profileId === "string" && !!value.profileId && value.profileId.length <= 128 && !/[\x00-\x1f]/.test(value.profileId))
      return { base: value.base, profileId: value.profileId };
  } catch { /* 损坏的指针不能触发网络请求。 */ }
}
export function reloadTerminalTarget(): TerminalRestoreTarget | undefined {
  // 新标签页或普通导航不自动打开任何终端，避免 sessionStorage 复制后抢占另一页的 Shell。
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const target = navigation?.type === "reload" ? readTerminal() : undefined;
  // 继承或损坏的标记不能留到下一次刷新时再生效。
  if (!target) forgetTerminal();
  return target;
}
