import { useEffect, useState } from "preact/hooks";
import { getServerOverview, type ServerOverview } from "./api/adminServers";
import { errorMessage } from "./connectionStore";

export function useAdminServerOverview(base: string, enabled: boolean) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ base: string; profiles: ServerOverview[]; loading: boolean; error: string }>(
    { base, profiles: [], loading: false, error: "" },
  );
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setState(previous => ({ base, profiles: previous.base === base ? previous.profiles : [], loading: true, error: "" }));
    void getServerOverview(base, controller.signal).then(profiles => {
      if (!controller.signal.aborted) setState({ base, profiles, loading: false, error: "" });
    }, cause => {
      if (!controller.signal.aborted) setState({ base, profiles: [], loading: false, error: `服务器概览加载失败：${errorMessage(cause)}` });
    });
    // 切换账号或连接方式后丢弃旧请求，概览不参与终端、目录或监控的运行态选择。
    return () => controller.abort();
  }, [base, enabled, revision]);
  return { profiles: state.base === base ? state.profiles : [], loading: enabled && state.loading,
    error: state.base === base ? state.error : "", refresh: () => setRevision(value => value + 1) };
}
