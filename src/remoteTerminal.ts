import { closeTerminal, readTerminal, resizeTerminal, writeTerminal, type TerminalSize } from "./api/sshTerminal";

type Events = {
  output: (text: string) => void;
  ended: (cause?: unknown) => void;
  resizeFailed: (cause: unknown) => void;
};

export function remoteTerminal(base: string, sessionId: string, events: Events) {
  const controller = new AbortController();
  const { signal } = controller;
  let pollTimer: number | undefined;
  let resizeTimer: number | undefined;
  let nextSize: TerminalSize | undefined;
  let resizing = false;

  function stop() {
    controller.abort();
    clearTimeout(pollTimer);
    clearTimeout(resizeTimer);
  }

  async function poll() {
    try {
      const { output, closed } = await readTerminal(base, sessionId, signal);
      if (signal.aborted) return;
      if (output) events.output(output);
      if (closed) {
        stop();
        events.ended();
        return;
      }
      // read 会消费后端缓冲区。同一会话只发一个轮询请求，保证输出顺序。
      pollTimer = window.setTimeout(poll, output ? 90 : 250);
    } catch (cause) {
      if (signal.aborted) return;
      stop();
      events.ended(cause);
      void closeTerminal(base, sessionId).catch(() => {});
    }
  }

  async function flushSize() {
    if (!nextSize || resizing || signal.aborted) return;
    const size = nextSize;
    nextSize = undefined;
    resizing = true;
    try { await resizeTerminal(base, sessionId, size, signal); }
    catch (cause) { if (!signal.aborted) events.resizeFailed(cause); }
    finally {
      resizing = false;
      if (nextSize && !signal.aborted) {
        clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(flushSize, 90);
      }
    }
  }

  return {
    start: poll,
    write: (input: string) => writeTerminal(base, sessionId, input, signal),
    resize(size: TerminalSize) {
      if (signal.aborted) return;
      nextSize = size;
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(flushSize, 90);
    },
    close(keepalive = false) {
      stop();
      return closeTerminal(base, sessionId, keepalive);
    },
  };
}
