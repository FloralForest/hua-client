import { X } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { AuthType, defaultAdvanced, getConnection, type ConnectionDetail, type ManagedProfile, type SshConnectionPayload } from "./api/sshConnection";
import { errorMessage } from "./connectionStore";
import { validProfile } from "./workspace";
import { SoftSelect } from "./SoftSelect";

type Tab = "basic" | "auth" | "advanced";
const tabs: [Tab, string][] = [["basic", "基本信息"], ["auth", "认证"], ["advanced", "高级选项"]];

export function SSHConnectionModal({ base, profile, onSave, onClose }: {
  base: string; profile?: ManagedProfile; onSave: (payload: SshConnectionPayload) => Promise<void>; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const inProgress = useRef(false);
  const [detail, setDetail] = useState<ConnectionDetail>();
  const [tab, setTab] = useState<Tab>("basic");
  const [auth, setAuth] = useState(profile?.authType ?? AuthType.PASSWORD);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(!!profile);
  const [attempt, setAttempt] = useState(0);
  const form = detail ?? (profile ? undefined : defaultAdvanced);
  const title = profile ? "编辑服务端连接" : "添加服务端连接";

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    if (!profile) return;
    const controller = new AbortController();
    // 列表不含高级参数；编辑前加载详情，避免默认值覆盖已有配置。
    setLoading(true);
    setError("");
    void getConnection(base, profile.id, controller.signal).then((saved) => {
      if (controller.signal.aborted) return;
      setDetail(saved);
      setAuth(saved.authType);
    }, (cause: unknown) => {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [base, profile?.id, attempt]);

  async function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    if (inProgress.current || !form) return;
    const data = new FormData(event.currentTarget);
    const read = (name: string) => String(data.get(name) ?? "");
    const basic = { name: read("name").trim(), host: read("host").trim(), port: Number(read("port")),
      username: read("username").trim() };
    if (!validProfile(basic)) {
      setTab("basic");
      setError("请填写连接名称、有效主机名或 IP、1–65535 的端口及用户名。");
      return;
    }
    const password = auth === AuthType.PASSWORD ? read("password") : "";
    const privateKey = auth === AuthType.PRIVATE_KEY ? read("privateKey").trim() : "";
    if ((!detail || detail.authType !== auth) && !password && !privateKey) {
      setTab("auth");
      setError(auth === AuthType.PASSWORD ? "请填写 SSH 密码。" : "请粘贴 SSH 私钥。");
      return;
    }
    const connectTimeout = Number(read("connectTimeout"));
    const keepaliveInterval = Number(read("keepaliveInterval"));
    if (!read("connectTimeout") || !read("keepaliveInterval")
      || !Number.isInteger(connectTimeout) || connectTimeout < 1 || connectTimeout > 60
      || !Number.isInteger(keepaliveInterval) || keepaliveInterval < 0 || keepaliveInterval > 3600) {
      setTab("advanced");
      setError("连接超时应为 1–60 秒，保活间隔应为 0–3600 秒。");
      return;
    }
    inProgress.current = true;
    setSaving(true);
    setError("");
    try {
      // 凭据只用于这次写请求，编辑时留空不发送，不会写进列表或 localStorage。
      await onSave({
        connectionId: detail?.id, connectionName: basic.name, host: basic.host, port: basic.port, username: basic.username,
        authType: auth, password: password || undefined, privateKey: privateKey || undefined,
        connectTimeout, keepaliveInterval, startupCommand: read("startupCommand"),
        compression: data.has("compression"), strictHostKeyCheck: data.has("strictHostKeyCheck"),
      });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      inProgress.current = false;
      setSaving(false);
    }
  }

  return <dialog ref={dialog} class="workspace-dialog managed-dialog" aria-labelledby="managed-title"
    onCancel={(event) => { if (inProgress.current) event.preventDefault(); }} onClose={onClose}>
    <form noValidate onSubmit={submit}>
      <div class="dialog-heading">
        <h2 id="managed-title">{title}</h2>
        <button type="button" class="icon-button" title="关闭" aria-label="关闭" disabled={saving} onClick={onClose}><X size={19} /></button>
      </div>
      {loading && <p class="delete-prompt" role="status">正在加载连接…</p>}
      {form && <>
        <div class="dialog-tabs" role="group" aria-label="连接设置">
          {tabs.map(([key, text]) => <button key={key} type="button" class="compact-button" aria-pressed={tab === key}
            onClick={() => setTab(key)}>{text}</button>)}
        </div>
        <div class="dialog-fields" hidden={tab !== "basic"}>
          <label>名称<input autoFocus name="name" maxLength={64} defaultValue={detail?.name} /></label>
          <div class="host-fields">
            <label>主机<input name="host" maxLength={253} defaultValue={detail?.host} /></label>
            <label>端口<input name="port" type="number" min="1" max="65535" defaultValue={detail?.port ?? 22} /></label>
          </div>
          <label>用户名<input name="username" maxLength={128} defaultValue={detail?.username} /></label>
        </div>
        <div class="dialog-fields" hidden={tab !== "auth"}>
          <label>认证方式<SoftSelect label="认证方式" value={auth} disabled={saving}
            onChange={(next) => setAuth(Number(next) === 2 ? 2 : 1)}
            options={[{ value: 1, label: "密码" }, { value: 2, label: "私钥" }]} /></label>
          {auth === AuthType.PASSWORD
            ? <label>SSH 密码<input name="password" type="password" autoComplete="new-password" placeholder={profile ? "留空保持原密码" : undefined} /></label>
            : <label>SSH 私钥<textarea name="privateKey" rows={4} maxLength={65_536} autoComplete="off" spellcheck={false}
              placeholder={profile ? "留空保持原私钥" : undefined} /></label>}
        </div>
        <div class="dialog-fields" hidden={tab !== "advanced"}>
          <div class="ssh-timing">
            <label>连接超时（秒）<input name="connectTimeout" type="number" min="1" max="60" defaultValue={form.connectTimeout} /></label>
            <label>保活间隔（秒）<input name="keepaliveInterval" type="number" min="0" max="3600" defaultValue={form.keepaliveInterval} /></label>
          </div>
          <label>启动命令（仅保存）<input name="startupCommand" maxLength={512} defaultValue={form.startupCommand} /></label>
          <label class="dialog-check"><input name="compression" type="checkbox" defaultChecked={form.compression} /> 启用压缩</label>
          <label class="dialog-check"><input name="strictHostKeyCheck" type="checkbox" defaultChecked={form.strictHostKeyCheck} /> 严格主机密钥检查</label>
        </div>
      </>}
      {error && <p class="form-error" role="alert">{error}</p>}
      <div class="dialog-actions">
        <button type="button" class="compact-button" disabled={saving} onClick={onClose}>取消</button>
        {!form && !loading && <button type="button" class="compact-button" onClick={() => setAttempt((n) => n + 1)}>重新加载</button>}
        <button type="submit" class="primary-button" disabled={saving || loading || !form}>{saving ? "保存中…" : "保存"}</button>
      </div>
    </form>
  </dialog>;
}
