"use client";

import { Activity, Check, Circle, Timer } from "lucide-preact";
import { useEffect, useState } from "preact/hooks";
import type { ChatExecution } from "../hooks/useAgentChat";
import { CHAT_STAGES } from "../types/api";

function duration(start: number, end: number) {
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
}

export default function ChatProgress({ execution, creating, rendering }: {
  execution: ChatExecution; creating: boolean; rendering: boolean;
}) {
  const [clock, setClock] = useState(execution.startedAt);
  const { startedAt, accepted, stages, finishedAt, outcome } = execution;
  const running = finishedAt === undefined;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running, startedAt]);
  const end = finishedAt ?? Math.max(clock, startedAt);
  const active = stages.filter((stage) => stage.finishedAt === undefined);
  const status = !running ? (outcome === "completed" ? "执行完成" : "未完成")
    : rendering ? "等待画布加载确认" : creating ? "正在创建会话" : !accepted ? "等待后端接收"
    : active.length ? active.map(({ stage }) => CHAT_STAGES[stage]).join("、") : "等待下一阶段";

  return (
    <details open={running} className="run-progress" aria-label="执行详情">
      <summary>
        <Activity size={16} aria-hidden="true" />
        <span>执行详情</span>
        <span className="run-duration" aria-live="off"><Timer size={14} aria-hidden="true" />{running ? "已等待" : "耗时"} {duration(startedAt, end)}</span>
      </summary>
      <p className="run-stage-current" role="status" aria-label={running ? (creating ? "正在创建会话" : "智能体正在回复") : undefined}>{status}</p>
      {stages.length > 0 && <ul className="run-stage-list">
        {stages.map((step) => (
          <li key={step.id}>
            {step.finishedAt ? <Check size={14} aria-hidden="true" /> : <Circle size={12} aria-hidden="true" />}
            <span>{CHAT_STAGES[step.stage]}</span>
            <span className="run-duration" aria-live="off">{step.finishedAt ? "已结束" : running ? "尚未收到结束事件" : "未确认结束"} · {duration(step.startedAt, step.finishedAt ?? end)}</span>
          </li>
        ))}
      </ul>}
    </details>
  );
}
