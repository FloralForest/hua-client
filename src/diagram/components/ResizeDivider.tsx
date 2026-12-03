"use client";

import { GripVertical } from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";

export default function ResizeDivider({ label, paneId, reserveId, reserve, min, max, initial, direction = 1, className, onResize }: {
  label: string;
  paneId: string;
  reserveId: string;
  reserve: number;
  min: number;
  max: number;
  initial: number;
  direction?: 1 | -1;
  className: string;
  onResize: (value: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; width: number; limit: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [size, setSize] = useState({ width: initial, limit: max });

  function measure() {
    const width = Math.round(document.getElementById(paneId)?.getBoundingClientRect().width ?? initial);
    const available = Math.floor(document.getElementById(reserveId)?.getBoundingClientRect().width ?? reserve);
    return { width, limit: Math.max(min, Math.min(max, width + available - reserve)) };
  }

  useEffect(() => {
    const pane = document.getElementById(paneId);
    const canvas = document.getElementById(reserveId);
    const observer = new ResizeObserver(() => {
      if (!ref.current?.getClientRects().length) return;
      const width = Math.round(pane?.getBoundingClientRect().width ?? initial);
      const available = Math.floor(canvas?.getBoundingClientRect().width ?? reserve);
      const limit = Math.max(min, Math.min(max, width + available - reserve));
      setSize((current) => current.width === width && current.limit === limit ? current : { width, limit });
    });
    if (pane) observer.observe(pane);
    if (canvas) observer.observe(canvas);
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, [paneId, reserveId, reserve, min, max, initial]);

  function apply(width: number, limit: number) {
    onResize(Math.round(Math.max(min, Math.min(width, limit))));
  }

  function start(event: JSX.TargetedPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    const { width, limit } = measure();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, x: event.clientX, width, limit };
    setDragging(true);
  }

  function move(event: JSX.TargetedPointerEvent<HTMLDivElement>) {
    const current = drag.current;
    // 用起点宽度加位移；拖到 iframe 上方也由分隔条接收指针。
    if (current?.pointer === event.pointerId) apply(current.width + (event.clientX - current.x) * direction, current.limit);
  }

  function stop(event: JSX.TargetedPointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
  }

  function keyboard(event: JSX.TargetedKeyboardEvent<HTMLDivElement>) {
    const { width, limit } = measure();
    const step = event.shiftKey ? 32 : 12;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") apply(width + (event.key === "ArrowRight" ? step : -step) * direction, limit);
    else if (event.key === "Home" || event.key === "End") apply(event.key === "Home" ? min : limit, limit);
    else return;
    event.preventDefault();
  }

  return <div ref={ref} className={`workspace-divider ${className}`} data-dragging={dragging || undefined}
    role="separator" aria-orientation="vertical" aria-label={label} aria-controls={paneId}
    aria-valuemin={min} aria-valuemax={size.limit} aria-valuenow={Math.min(size.limit, Math.max(min, size.width))}
    title={label} tabIndex={0} onKeyDown={keyboard} onDblClick={() => apply(initial, measure().limit)}
    onPointerDown={start} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}>
    <GripVertical size={13} aria-hidden="true" />
  </div>;
}
