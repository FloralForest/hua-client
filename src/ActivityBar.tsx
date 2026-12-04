import { Activity, Files, Server, Workflow } from "lucide-preact";

// 功能入口集中定义；后续新增功能在竖栏扩展，不再占用内容区的横向标签位置。
const activities = [
  { id: "servers", label: "服务器", panel: "server-content", Icon: Server },
  { id: "files", label: "文件目录", panel: "files-content", Icon: Files },
  { id: "monitor", label: "服务器监控", panel: "monitor-content", Icon: Activity },
  { id: "diagram", label: "流程图", panel: "diagram-content", Icon: Workflow },
] as const;

export type SidebarView = typeof activities[number]["id"];

type Props = { view: SidebarView; expanded: boolean; onSelect: (view: SidebarView) => void };

export function ActivityBar({ view, expanded, onSelect }: Props) {
  return <nav id="activity-bar" class="activity-bar" role="tablist" aria-label="功能导航" aria-orientation="vertical"
    onKeyDown={(event) => {
      if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
      const current = buttons.indexOf(event.target as HTMLButtonElement);
      if (current < 0) return;
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
      onSelect(activities[next]!.id);
    }}>
    {activities.map(({ id, label, panel, Icon }) => <button key={id} id={`activity-${id}`} type="button" role="tab"
      title={label} aria-label={label} aria-controls={panel} aria-selected={expanded && view === id}
      onClick={() => onSelect(id)}><Icon size={21} strokeWidth={1.7} /></button>)}
    <div class="activity-spacer" />
  </nav>;
}
