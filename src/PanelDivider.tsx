import { useRef } from "preact/hooks";

type Props = {
  label: string;
  controls: string;
  value: number;
  min: number;
  max: number;
  direction: 1 | -1;
  onResize: (value: number) => void;
};

export function PanelDivider({ label, controls, value, min, max, direction, onResize }: Props) {
  const drag = useRef<{ id: number; x: number; value: number }>();
  const resize = (next: number) => onResize(Math.round(Math.min(max, Math.max(min, next))));

  return <div class="panel-divider" role="separator" aria-label={label} aria-controls={controls}
    aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} tabIndex={0}
    onPointerDown={(event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      drag.current = { id: event.pointerId, x: event.clientX, value };
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.focus();
      event.preventDefault();
    }}
    onPointerMove={(event) => {
      const start = drag.current;
      if (start?.id === event.pointerId) resize(start.value + (event.clientX - start.x) * direction);
    }}
    onLostPointerCapture={() => { drag.current = undefined; }}
    onKeyDown={(event) => {
      let next: number;
      switch (event.key) {
        case "ArrowLeft": next = value - 16 * direction; break;
        case "ArrowRight": next = value + 16 * direction; break;
        case "Home": next = min; break;
        case "End": next = max; break;
        default: return;
      }
      event.preventDefault();
      resize(next);
    }} />;
}
