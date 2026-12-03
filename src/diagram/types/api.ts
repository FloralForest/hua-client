/** 仅定义页面使用的 DTO；不接收模型密钥、完整 YAML 或 Runner 内部配置。 */
export interface ApiResponse<T> {
  code: string;
  info: string;
  data?: T;
}

export interface AgentConfig {
  agentId: string;
  agentName: string;
  agentDesc: string;
}

export interface CreateSessionRequest {
  agentId: string;
  userId: string;
}

export interface CreateSessionResponse {
  sessionId: string;
}

export interface ChatRequest extends CreateSessionRequest {
  sessionId: string;
  message: string;
}

export interface ChatResponse {
  content: string;
}

export const CHAT_STAGES = {
  plan: "分析需求",
  draft: "生成图表初稿",
  "logic-review": "检查业务逻辑",
  "layout-review": "检查图表布局",
  repair: "修正图表",
  format: "整理最终图表",
  answer: "生成回答",
} as const;

export type ChatProgressEvent = { kind: "accepted" } | {
  kind: "stage";
  id: number;
  stage: keyof typeof CHAT_STAGES;
  status: "running" | "finished";
};

/** 绘图 Agent 的 content 内层协议；user 是请求补充信息，消息发送者仍是 Agent。 */
export interface DrawioAgentReply {
  type: "user" | "drawio";
  content: string;
}

export interface DiagramUpdate {
  id: string;
  xml: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "agent";
  content: string;
  time?: string;
  diagramXml?: string;
  diagramError?: string;
}

export interface ChatFailure {
  messageId: string;
  content: string;
  message: string;
}
