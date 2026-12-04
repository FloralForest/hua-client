import { accountKey } from "./auth/identity";

export type SshProfile = {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
};

const profileKey = "huassh:profiles:v1";
export const defaultAgentUrl = "http://127.0.0.1:8092";
export const agentUrlKey = "huassh:agent-url:v2";
const legacyAgentUrlKey = "huassh:agent-url:v1";
const legacyDefaultAgentUrl = "http://127.0.0.1:8091";
const hostPattern = /^[a-zA-Z0-9][a-zA-Z0-9.:%_-]{0,252}$|^::[a-zA-Z0-9.:%_-]{0,251}$/;
const userPattern = /^[a-zA-Z0-9_][a-zA-Z0-9_.@\\-]{0,127}$/;

export function validProfile({ name, host, port, username }: Omit<SshProfile, "id">) {
  return name.length > 0 && name.length <= 64 && hostPattern.test(host)
    && Number.isInteger(port) && port > 0 && port <= 65535 && userPattern.test(username);
}

export function readProfiles(): SshProfile[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(accountKey(profileKey)) || "[]");
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    return parsed.flatMap((entry) => {
      if (!entry || typeof entry.id !== "string" || seen.has(entry.id)
        || typeof entry.name !== "string" || typeof entry.host !== "string"
        || typeof entry.username !== "string" || !validProfile(entry)) return [];
      seen.add(entry.id);
      // 只恢复公开字段；即使外部导入的数据带密码也不会读回。
      const { id, name, host, port, username } = entry;
      return [{ id, name, host, port, username }];
    });
  } catch {
    return [];
  }
}

export function saveProfiles(profiles: SshProfile[]) {
  localStorage.setItem(accountKey(profileKey), JSON.stringify(profiles));
}

export function normalizeAgentUrl(input: string) {
  const url = new URL(input.trim());
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash
    || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) {
    throw new Error("请输入本机 HTTP 或 HTTPS 服务地址，不要包含密码或令牌。");
  }
  return url.href.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
}

export function readAgentUrl() {
  try {
    const saved = localStorage.getItem(agentUrlKey);
    if (saved) return normalizeAgentUrl(saved);
    const legacy = localStorage.getItem(legacyAgentUrlKey);
    if (legacy) {
      const url = normalizeAgentUrl(legacy);
      // 旧默认端口和另一个项目共用；只迁移旧默认，保留其他自定义地址。
      if (url !== legacyDefaultAgentUrl) return url;
    }
    return defaultAgentUrl;
  } catch {
    return defaultAgentUrl;
  }
}
