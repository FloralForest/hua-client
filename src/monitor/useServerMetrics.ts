import { useEffect, useRef, useState } from "preact/hooks";
import { getServerMetrics } from "../api/serverMetrics";
import { errorMessage } from "../connectionStore";
import { appendSample, HOST_LIMIT, type MetricsSample } from "./metrics";

export function useServerMetrics(base: string, id: string, connected: boolean, visible: boolean) {
  const [automatic, setAutomatic] = useState(true);
  // 默认半秒提供更及时的反馈；后续仍串行采样，不让慢请求堆积。
  const [interval, setInterval] = useState(500);
  const [revision, setRevision] = useState(0);
  const [hidden, setHidden] = useState(document.hidden);
  const cache = useRef(new Map<string, MetricsSample[]>());
  const manual = useRef(0);
  const key = `${base}|${id}`;
  const [state, setState] = useState({ key, pending: false, error: "", history: [] as MetricsSample[] });

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    let inFlight = false;
    setState((old) => ({ key, pending: false, error: old.key === key ? old.error : "", history: cache.current.get(key) ?? [] }));
    async function collect() {
      if (!alive || !visible || !connected || !id || document.hidden || inFlight || (!automatic && manual.current === revision)) return;
      manual.current = revision;
      inFlight = true;
      request = new AbortController();
      const controller = request;
      setState((old) => ({ ...old, key, pending: true }));
      try {
        const result = await getServerMetrics(base, id, controller.signal);
        if (!alive || controller.signal.aborted) return;
        const history = appendSample(cache.current.get(key) ?? [], result);
        cache.current.delete(key);
        cache.current.set(key, history);
        while (cache.current.size > HOST_LIMIT) cache.current.delete(cache.current.keys().next().value!);
        setState({ key, pending: false, error: "", history });
      } catch (cause) {
        if (alive && !controller.signal.aborted) setState((old) => ({ ...old, key, pending: false, error: errorMessage(cause) }));
      } finally {
        inFlight = false;
        if (alive) {
          setState((old) => ({ ...old, pending: false }));
          // 一次完成后再排下一次；慢请求不能积压成并发采样。
          if (automatic && !document.hidden) timer = setTimeout(() => void collect(), interval);
        }
      }
    }
    function visibility() {
      setHidden(document.hidden);
      clearTimeout(timer);
      if (document.hidden) request?.abort();
      else void collect();
    }
    document.addEventListener("visibilitychange", visibility);
    void collect();
    return () => {
      // 切服务器、断开 SSH、切功能或改服务地址后，迟到结果不能覆盖新目标。
      alive = false;
      clearTimeout(timer);
      request?.abort();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [base, id, connected, visible, automatic, interval, revision]);

  const current = state.key === key ? state : { key, pending: false, error: "", history: cache.current.get(key) ?? [] };
  return { ...current, automatic, setAutomatic, interval, setInterval, paused: !automatic || hidden || !visible,
    refresh: () => { if (!current.pending) setRevision((value) => value + 1); } };
}
