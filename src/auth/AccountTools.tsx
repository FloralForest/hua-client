import { LogOut, Plus, UserRound, Users, X } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { authRequest, type Account } from "./session";

export function AccountTools({ user, onLogout }: { user: Account; onLogout: () => Promise<void> }) {
  const [open, setOpen] = useState(false), [leaving, setLeaving] = useState(false);
  return <>
    <span class="account-name" title={user.username}><UserRound size={14} />{user.username}</span>
    {user.role === "ADMIN" && <button class="icon-button" type="button" title="账号管理" aria-label="账号管理" onClick={() => setOpen(true)}><Users size={16} /></button>}
    <button class="icon-button" type="button" title="退出登录" aria-label="退出登录" disabled={leaving}
      onClick={() => { setLeaving(true); void onLogout().catch(() => {}).finally(() => setLeaving(false)); }}><LogOut size={16} /></button>
    {open && <AccountManager onClose={() => setOpen(false)} />}
  </>;
}
function AccountManager({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null), lock = useRef(false);
  const [users, setUsers] = useState<Account[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [username, setUsername] = useState(""), [password, setPassword] = useState("");
  useEffect(() => { dialog.current?.showModal(); void authRequest("/api/v1/admin/users").then(setUsers).catch(() => setError("账号列表加载失败")); }, []);
  async function submit(event: SubmitEvent) {
    event.preventDefault(); if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const created = await authRequest("/api/v1/admin/users", { username, password });
      setUsers((items) => [created, ...items]); setUsername(""); setPassword("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "创建失败"); }
    finally { lock.current = false; setBusy(false); }
  }
  return <dialog ref={dialog} class="workspace-dialog account-dialog" aria-labelledby="accounts-title" onClose={onClose} onCancel={(event) => { if (busy) event.preventDefault(); }}>
    <header class="dialog-heading"><h2 id="accounts-title">账号管理</h2><button class="icon-button" title="关闭" aria-label="关闭账号管理" disabled={busy} onClick={onClose}><X size={17} /></button></header>
    <ul class="account-list">{users.map((account) => <li key={account.id}><span>{account.username}</span><small>{account.role === "ADMIN" ? "管理员" : "普通账号"}</small></li>)}</ul>
    <form onSubmit={submit}>
      <div class="dialog-fields"><label>新账号<input name="newUsername" value={username} pattern="[a-zA-Z0-9_][a-zA-Z0-9_.-]{2,31}" minLength={3} maxLength={32} required autoComplete="off" onInput={(event) => setUsername(event.currentTarget.value)} /></label>
        <label>初始密码<input name="newPassword" type="password" minLength={12} maxLength={72} required autoComplete="new-password" value={password} onInput={(event) => setPassword(event.currentTarget.value)} /></label>
      </div>
      {error && <p class="form-error" role="alert">{error}</p>}
      <div class="dialog-actions"><button type="submit" class="primary-button" disabled={busy}><Plus size={15} />创建普通账号</button></div>
    </form>
  </dialog>;
}
