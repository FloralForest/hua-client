import type { DrawioAgentReply } from "../types/api";

export type DiagramResult = { kind: "diagram"; xml: string } | { kind: "text" } | { kind: "invalid"; message: string };

/** 只用于绘图工作区；先解析 JSON 类型，再校验 XML，补充问题绝不能触发画布更新。 */
export function parseDiagramReply(content: string): { content: string; diagram: DiagramResult } {
  const candidate = content.trim().replace(/^```json\s*\n([\s\S]*?)\n```$/i, "$1").trim();
  const invalid = (message: string) => ({ content: "未能读取绘图结果。", diagram: { kind: "invalid" as const, message } });
  // 兼容旧 Agent 的纯文本/XML；新协议 JSON 损坏时不从中强行提取 XML。
  if (!candidate.startsWith("{") && !candidate.startsWith("[")) return { content, diagram: extractDiagram(content) };
  if (new TextEncoder().encode(candidate).byteLength > 2_000_000) return invalid("绘图回复超过 2 MB，未替换当前画布。");
  let value: unknown;
  try { value = JSON.parse(candidate); }
  catch { return invalid("绘图回复不是完整的 JSON，未替换当前画布。"); }
  if (!value || typeof value !== "object" || Array.isArray(value) || !("type" in value) || !("content" in value)
    || (value.type !== "user" && value.type !== "drawio") || typeof value.content !== "string" || !value.content.trim()) {
    return invalid("绘图回复的 type 或 content 不符合约定，未替换当前画布。");
  }
  // 仅取页面需要的两个字段，不展示模型可能附带的内部分析等额外字段。
  const reply: DrawioAgentReply = { type: value.type, content: value.content };
  if (reply.type === "user") return { content: reply.content, diagram: { kind: "text" } };
  const diagram = extractDiagram(reply.content);
  if (diagram.kind === "text") return invalid("drawio 回复中没有有效的图表 XML，未替换当前画布。");
  return { content: "图表已生成。", diagram };
}

/** 模型文本不可信：使用 XML 解析器校验，再交给 draw.io；绝不作为页面 HTML 插入。 */
export function extractDiagram(content: string): DiagramResult {
  let candidate = content.trim();
  const fenced = /^```(?:xml|drawio)?\s*\n([\s\S]*?)\n```$/i.exec(candidate);
  if (fenced) candidate = fenced[1].trim();
  if (!/<(?:mxfile|mxGraphModel)\b/.test(candidate)) return { kind: "text" };
  if (new TextEncoder().encode(candidate).byteLength > 2_000_000) return { kind: "invalid", message: "图表 XML 超过 2 MB，未替换当前画布。" };
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(candidate)) return { kind: "invalid", message: "图表包含不支持的外部声明，未替换当前画布。" };
  const document = new DOMParser().parseFromString(candidate, "application/xml");
  const root = document.documentElement;
  if (document.querySelector("parsererror") || !["mxfile", "mxGraphModel"].includes(root?.tagName)) return { kind: "invalid", message: "返回的图表 XML 不完整或格式错误，未替换当前画布。" };
  const diagrams = root.tagName === "mxfile" ? Array.from(root.children) : [root];
  if (!diagrams.length || diagrams.some((diagram) => root.tagName === "mxfile" && (diagram.tagName !== "diagram" || !diagram.textContent?.trim() && !diagram.children.length))) return { kind: "invalid", message: "返回的图表没有有效页面，未替换当前画布。" };
  // 支持 mxfile（含 draw.io 原生压缩页）及独立 mxGraphModel；内容是否可加载仍由编辑器确认。
  if (root.tagName === "mxfile" && diagrams.some((diagram) => diagram.children.length > 0 && (diagram.children.length !== 1 || diagram.firstElementChild?.tagName !== "mxGraphModel" || !diagram.querySelector("mxGraphModel > root > mxCell")))) return { kind: "invalid", message: "返回的图表缺少有效节点，未替换当前画布。" };
  if (root.tagName === "mxGraphModel" && !root.querySelector("root > mxCell")) return { kind: "invalid", message: "返回的图表缺少节点，未替换当前画布。" };
  return { kind: "diagram", xml: candidate };
}
