import { useEffect, useRef, useState } from "preact/hooks";
import { getServerDetails, type ServerDetails } from "../api/serverDetails";
import { errorMessage } from "../connectionStore";
import { appendIoSample, DETAILS_INTERVAL, type IoSample } from "./details";
import { HOST_LIMIT } from "./metrics";

type Snapshot = { latest?: ServerDetails; history: IoSample[] };
export function useServerDetails(base: string, id: string, connected: boolean, visible: boolean, automatic: boolean, interval: number, revision: number) {
  const cache = useRef(new Map<string, Snapshot>());
  const refresh = useRef<() => void>(() => {});
  const key = `${base}|${id}`;
  const [state, setState] = useState<Snapshot & { key: string; pending: boolean; error: string }>({ key, history: [], pending: false, error: "" });
  const delay = Math.max(DETAILS_INTERVAL, interval);

  useEffect(() => {
    let alive = true, inFlight = false;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setState((old) => ({ key, history: [], ...cache.current.get(key), pending: false, error: old.key === key ? old.error : "" }));
    async function collect(force = false) {
      if (!alive || !visible || !connected || !id || document.hidden || inFlight || !automatic && !force) return;
      clearTimeout(timer);
      inFlight = true;
      const controller = request = new AbortController();
      setState((old) => ({ ...old, pending: true }));
      try {
        const latest = await getServerDetails(base, id, controller.signal);
        if (!alive || controller.signal.aborted) return;
        const value = { latest, history: appendIoSample(cache.current.get(key)?.history ?? [], latest) };
        cache.current.delete(key); cache.current.set(key, value);
        while (cache.current.size > HOST_LIMIT) cache.current.delete(cache.current.keys().next().value!);
        setState({ ...value, key, pending: false, error: "" });
      } catch (cause) {
        if (alive && !controller.signal.aborted) setState((old) => ({ ...old, pending: false, error: errorMessage(cause) }));
      } finally {
        inFlight = false;
        if (alive) {
          setState((old) => ({ ...old, pending: false }));
          if (automatic && !document.hidden) timer = setTimeout(() => void collect(), delay);
        }
      }
    }
    function visibility() {
      clearTimeout(timer);
      if (document.hidden) request?.abort();
      else void collect();
    }
    refresh.current = () => { void collect(true); };
    document.addEventListener("visibilitychange", visibility);
    void collect();
    return () => {
      alive = false; clearTimeout(timer); request?.abort(); refresh.current = () => {};
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [base, id, connected, visible, automatic, delay]);

  // 手动刷新不重建轮询器；扩展请求尚未完成时直接忽略，不重复打开远端通道。
  useEffect(() => { if (revision > 0) refresh.current(); }, [revision]);
  return state.key === key ? state : { key, history: [], ...cache.current.get(key), pending: false, error: "" };
}
