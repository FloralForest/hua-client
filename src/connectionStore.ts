import { useEffect, useRef, useState } from "preact/hooks";
import { ConnectionStatus, deleteConnection, getConnectionList, saveConnection, setConnected,
  type ManagedProfile, type SshConnectionPayload } from "./api/sshConnection";

export function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : "操作失败，请检查后端日志。";
}

export function useConnectionStore(base: string, enabled: boolean) {
  const [refreshId, setRefreshId] = useState(0);
  const [state, setState] = useState<{ base: string; profiles: ManagedProfile[]; loading: boolean; error: string }>(
    { base, profiles: [], loading: true, error: "" },
  );
  const [pending, setPending] = useState<string>();
  const active = useRef<{ base: string; id: string }>();
  const currentBase = useRef(base);
  currentBase.current = base;
  const listing = useRef<AbortController>();

  function refresh() {
    // 旧终端退出时，不能刷新用户已切换的新服务，也不能覆盖进行中的写入。
    if (currentBase.current === base && !active.current) setRefreshId((id) => id + 1);
  }

  useEffect(() => {
    // 本机目录和 SFTP 不需要访问服务端接口。
    if (!enabled) return;
    const controller = new AbortController();
    listing.current = controller;
    setState((prev) => ({ base, profiles: prev.base === base ? prev.profiles : [], loading: true, error: "" }));
    void getConnectionList(base, controller.signal).then((profiles) => {
      if (!controller.signal.aborted && currentBase.current === base) {
        setState({ base, profiles, loading: false, error: "" });
      }
    }, (cause: unknown) => {
      if (!controller.signal.aborted && currentBase.current === base) {
        setState((prev) => ({ ...prev, loading: false, error: errorMessage(cause) }));
      }
    });
    return () => controller.abort();
  }, [base, enabled, refreshId]);

  async function run<T>(id: string, operation: () => Promise<T>, apply: (profiles: ManagedProfile[], value: T) => ManagedProfile[]) {
    if (active.current) throw new Error("正在处理另一项 SSH 操作。");
    const operationKey = { base, id };
    active.current = operationKey;
    // 防止较早发出的列表请求覆盖刚完成的写入结果。
    listing.current?.abort();
    setPending(id);
    setState((prev) => ({ ...prev, loading: false, error: "" }));
    try {
      const value = await operation();
      if (currentBase.current === base && active.current === operationKey) {
        setState((prev) => ({ ...prev, profiles: apply(prev.profiles, value) }));
      }
      return value;
    } finally {
      if (active.current === operationKey) {
        active.current = undefined;
        setPending(undefined);
      }
    }
  }

  async function changeConnection(profile: ManagedProfile, connected: boolean) {
    await run(profile.id, () => setConnected(base, profile.id, connected),
      (profiles) => profiles.map((item) => item.id === profile.id
        ? { ...item, status: connected ? ConnectionStatus.CONNECTED : ConnectionStatus.DISCONNECTED } : item));
  }

  return {
    profiles: state.base === base ? state.profiles : [],
    loading: state.base !== base || state.loading,
    error: state.base === base ? state.error : "",
    pending, refresh,
    save: (payload: SshConnectionPayload) => run(payload.connectionId ?? "new", () => saveConnection(base, payload),
      (profiles, value) => profiles.some((profile) => profile.id === value.id)
        ? profiles.map((profile) => profile.id === value.id ? value : profile) : [value, ...profiles]),
    remove: (id: string) => run(id, () => deleteConnection(base, id), (profiles) => profiles.filter((profile) => profile.id !== id)),
    async ensureConnected(profile: ManagedProfile) {
      if (active.current || profile.status === ConnectionStatus.CONNECTING) throw new Error("正在处理另一项 SSH 操作。");
      if (profile.status !== ConnectionStatus.CONNECTED) await changeConnection(profile, true);
    },
    async toggle(profile: ManagedProfile) {
      const connected = profile.status !== ConnectionStatus.CONNECTED;
      try {
        await changeConnection(profile, connected);
      } catch (cause) {
        if (currentBase.current === base) {
          const message = errorMessage(cause);
          // 超时或断网并不代表服务端没执行；不猜测状态，也不自动重试写入。
          setState((prev) => ({ ...prev, error: message }));
        }
      }
    },
  };
}
