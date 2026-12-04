import { LogIn, SquareTerminal, UserRound } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { readAgentUrl } from "../workspace";
import { applySession, authRequest, loadSession, resetSession, updateSessionToken, type Account } from "./session";
import { useThemeStore } from "../themeStore";
import "./auth.css";

export function AuthGate({ children }: { children: (user: Account, logout: () => Promise<void>) => ComponentChildren }) {
  const [base] = useState(readAgentUrl);
  const [user, setUser] = useState<Account | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const lock = useRef(false), version = useRef(0), current = useRef<Account | null>(null);
  const theme = useThemeStore();
  async function check() {
    const attempt = ++version.current;
    try {
      const state = await loadSession(base);
      if (attempt !== version.current) return;
      updateSessionToken(state);
      if (current.current?.id !== state.user?.id) applySession(base, state);
      current.current = state.user; setUser(state.user); setError("");
    } catch (cause) { if (attempt === version.current) { resetSession(base); current.current = null; setUser(null); setError(cause instanceof Error ? cause.message : "无法连接登录服务"); } }
    finally { if (attempt === version.current) setLoading(false); }
  }
  useEffect(() => {
    setLoading(true); void check();
    const expired = () => { version.current++; resetSession(base); current.current = null; setUser(null); setError("登录已失效，请重新进入"); void check(); };
    const focus = () => { if (!lock.current) void check(); };
    const storage = (event: StorageEvent) => { if (event.key === "huassh:account-change") { resetSession(base); current.current = null; setUser(null); void check(); } };
    window.addEventListener("huassh:auth-expired", expired);
    window.addEventListener("focus", focus); window.addEventListener("storage", storage);
    return () => { version.current++; window.removeEventListener("huassh:auth-expired", expired); window.removeEventListener("focus", focus);
      window.removeEventListener("storage", storage); };
  }, [base]);
  function announce() { try { localStorage.setItem("huassh:account-change", crypto.randomUUID()); } catch { /* 本页仍会清理状态。 */ } }
  async function enter(testAccount: boolean) {
    if (lock.current) return;
    // 登录开始后，先前的身份检查不能覆盖这次登录结果。
    version.current++;
    lock.current = true; setBusy(true); setError("");
    try {
      // 测试入口仍走真实账号密码认证，不能在浏览器里伪造身份或临时创建游客。
      const value = await authRequest("/api/v1/auth/login", testAccount ? { username: "admin", password: "admin" } : { username, password }, base);
      if (!value?.user || typeof value.csrfToken !== "string") throw new Error("登录响应无效");
      applySession(base, value); current.current = value.user; setUser(value.user); setPassword(""); announce();
    } catch (cause) { await check(); setError(cause instanceof Error ? cause.message : "无法登录"); }
    finally { lock.current = false; setBusy(false); }
  }
  async function logout() {
    if (lock.current) return;
    version.current++;
    lock.current = true;
    try {
      await authRequest("/api/v1/auth/logout", {}, base);
      resetSession(base); current.current = null; setUser(null); setPassword(""); announce(); lock.current = false; await check();
    } catch { setError("退出未确认，请重试；不会假装已撤销后端登录"); throw new Error("退出未确认"); }
    finally { lock.current = false; }
  }
  if (user) return <>{children(user, logout)}{error && <p class="account-error" role="alert">{error}</p>}</>;
  return <main class="auth-page" data-theme={theme.name} style={theme.style}>
    <section class="auth-form" aria-labelledby="login-title">
      <div class="auth-brand"><SquareTerminal size={24} /><strong>HuaSSH</strong></div>
      <h1 id="login-title">登录工作台</h1>
      <form onSubmit={(event) => { event.preventDefault(); void enter(false); }}>
        <label>账号<input name="username" autoComplete="username" maxLength={64} value={username} required disabled={busy || loading}
          onInput={(event) => setUsername(event.currentTarget.value)} /></label>
        <label>密码<input name="password" type="password" autoComplete="current-password" maxLength={72} value={password} required disabled={busy || loading}
          onInput={(event) => setPassword(event.currentTarget.value)} /></label>
        {error && <p class="auth-error" role="alert">{error}</p>}
        <button type="submit" class="primary-button" disabled={busy || loading}><LogIn size={16} />登录</button>
        <button type="button" class="compact-button" disabled={busy || loading} onClick={() => void enter(true)}><UserRound size={16} />测试账号登录</button>
      </form>
    </section>
  </main>;
}
