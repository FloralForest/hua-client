import { Check, ChevronDown } from "lucide-preact";
import { createPortal } from "preact/compat";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import "./SoftSelect.css";

type Option = { value: string | number; label: string; disabled?: boolean };
type Props = {
  label: string; value: string | number; options: Option[]; onChange: (value: string) => void;
  disabled?: boolean; class?: string; quiet?: boolean;
};
type Placement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number; side: "top" | "bottom" };

export function SoftSelect({ label, value, options, onChange, disabled, class: className = "", quiet }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const search = useRef({ value: "", at: 0 });
  const [expanded, setExpanded] = useState(false);
  const [present, setPresent] = useState(false);
  const [active, setActive] = useState(-1);
  const [placement, setPlacement] = useState<Placement>();
  const selected = options.findIndex((option) => String(option.value) === String(value));
  const enabled = options.flatMap((option, index) => option.disabled ? [] : [index]);
  const unavailable = disabled || !enabled.length;
  const open = expanded && !unavailable;

  function show(index = selected) {
    if (unavailable) return;
    search.current = { value: "", at: 0 };
    setActive(enabled.includes(index) ? index : enabled[0]);
    setExpanded(true);
  }

  function toggle() {
    if (unavailable) return;
    if (!open) {
      search.current = { value: "", at: 0 };
      setActive(enabled.includes(selected) ? selected : enabled[0]);
    }
    // 连续点击以最新状态切换，不能让同一帧的第二次点击继续使用旧状态。
    setExpanded((previous) => !previous);
  }

  function choose(index: number) {
    const option = options[index];
    if (!option || option.disabled || unavailable) return;
    setExpanded(false);
    trigger.current?.focus({ preventScroll: true });
    // 重选当前项只收起菜单，不能重复切换智能体、刷新监控或触发认证变更。
    if (String(option.value) !== String(value)) onChange(String(option.value));
  }

  useLayoutEffect(() => {
    if (!open) return;
    setPresent(true);
    function place() {
      const button = trigger.current;
      if (!button || button.matches(":disabled") || !button.getClientRects().length) { setExpanded(false); return; }
      const rect = button.getBoundingClientRect();
      const viewport = window.visualViewport;
      const edgeX = viewport?.offsetLeft ?? 0;
      const edgeY = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? innerWidth;
      const height = viewport?.height ?? innerHeight;
      if (rect.bottom < edgeY || rect.top > edgeY + height) { setExpanded(false); return; }
      const below = edgeY + height - rect.bottom - 12;
      const above = rect.top - edgeY - 12;
      const side = below >= Math.min(280, options.length * 36 + 12) || below >= above ? "bottom" : "top";
      const menuWidth = Math.min(Math.max(rect.width, 160), width - 16);
      // 固定定位避开滚动容器裁切，并在屏幕边缘向上展开；弹窗内保留原生 dialog 的层级。
      setPlacement({ side, width: menuWidth, left: Math.max(edgeX + 8, Math.min(rect.left, edgeX + width - menuWidth - 8)),
        maxHeight: Math.max(36, Math.min(280, side === "bottom" ? below : above)),
        ...(side === "bottom" ? { top: rect.bottom + 6 } : { bottom: innerHeight - rect.top + 6 }) });
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !trigger.current?.contains(event.target) && !menu.current?.contains(event.target)) setExpanded(false);
    }
    function scroll(event: Event) { if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) place(); }
    function blur() { setExpanded(false); }
    place();
    const observer = new ResizeObserver(place);
    if (trigger.current) observer.observe(trigger.current);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", place);
    window.addEventListener("blur", blur);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("blur", blur);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [open, options.length]);

  useEffect(() => {
    if (open) return;
    setExpanded(false);
    // 先播放收起动画再卸载；收起期间不接受点击或辅助技术导航。
    const timer = window.setTimeout(() => { setPresent(false); setPlacement(undefined); }, 120);
    return () => clearTimeout(timer);
  }, [open]);

  useLayoutEffect(() => {
    // 监控列表会随采样变化；移除正在浏览的选项时不能留下悬空的键盘焦点。
    if (open && !enabled.includes(active)) setActive(enabled.includes(selected) ? selected : enabled[0]);
  }, [open, active, selected, options]);

  useLayoutEffect(() => {
    if (open && present && active >= 0) document.getElementById(`${id}-option-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, present, active]);

  function keyDown(event: KeyboardEvent) {
    if (unavailable || event.isComposing) return;
    if (event.key === "Tab") { setExpanded(false); return; }
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); setExpanded(false); return; }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (open) choose(active); else show();
      return;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      if (event.altKey && event.key === "ArrowUp") { setExpanded(false); return; }
      const end = event.key === "End";
      if (!open) { show(event.key === "Home" ? enabled[0] : end ? enabled[enabled.length - 1] : selected); return; }
      if (event.key === "Home" || end) setActive(end ? enabled[enabled.length - 1] : enabled[0]);
      else setActive(enabled[(enabled.indexOf(active) + (event.key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length]);
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const now = performance.now();
      const query = now - search.current.at > 700 ? event.key : search.current.value + event.key;
      search.current = { value: query, at: now };
      const prefix = [...query].every((character) => character === query[0]) ? query[0] : query;
      const start = open ? active : selected;
      const found = Array.from({ length: options.length }, (_, offset) => (start + offset + 1) % options.length)
        .find((index) => !options[index].disabled && options[index].label.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase()));
      if (found !== undefined) { if (!open) setExpanded(true); setActive(found); }
    }
  }

  // Portal 留在同一主题容器；认证弹窗里的菜单必须留在 dialog 内，不能落到遮罩后面。
  const host = trigger.current?.closest("dialog") ?? trigger.current?.closest(".workspace") ?? document.body;
  return <span class={`soft-select ${className}`} data-quiet={quiet || undefined}>
    <button ref={trigger} type="button" class="soft-select-trigger" role="combobox" aria-label={label}
      aria-expanded={open} aria-haspopup="listbox" aria-controls={present ? `${id}-list` : undefined}
      aria-activedescendant={open && present && options[active] ? `${id}-option-${active}` : undefined} disabled={!!unavailable}
      title={options[selected]?.label} onClick={toggle} onKeyDown={keyDown}
      onBlur={() => setExpanded(false)}>
      <span class="soft-select-value">{options[selected]?.label ?? options[0]?.label ?? "暂无选项"}</span>
      <ChevronDown size={14} class="soft-select-chevron" aria-hidden="true" />
    </button>
    {present && placement && createPortal(<div ref={menu} id={`${id}-list`} class="soft-select-menu" role="listbox"
      aria-label={label} aria-hidden={!open} inert={!open} data-open={open} data-side={placement.side}
      style={{ left: placement.left, top: placement.top, bottom: placement.bottom, width: placement.width, maxHeight: placement.maxHeight }}
      onMouseDown={(event) => event.preventDefault()}>
      {options.map((option, index) => <div key={String(option.value)} id={`${id}-option-${index}`} role="option"
        class="soft-select-option" aria-selected={index === selected} aria-disabled={option.disabled || undefined}
        data-active={index === active} onPointerMove={() => { if (!option.disabled) setActive(index); }} onClick={() => choose(index)}>
        <span>{option.label}</span><Check size={14} class="soft-select-check" aria-hidden="true" />
      </div>)}
    </div>, host)}
  </span>;
}
