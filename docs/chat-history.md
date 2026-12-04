# 聊天历史与智能体边界

## 原因

此前有三条不同的链路，不能混为一谈：

- 页面 `ChatPane` 的消息、userId、sessionId 只存在组件内存中；切换智能体、终端和刷新会清掉。
- `chat_stream` 使用 ADK 的轻量内存 Session，没有复用 ReAct 节点的消息落库机制。已有数据库仓储并不代表当前页面已保存、查询和恢复聊天。
- 流程图走独立的浏览器历史。这次不迁移或改写它的归档。

## 本次实现

- 工作台使用现有 `chat_session`、`chat_message` 表保存会话、用户问题和完成的助手正文。不新增或修改表结构。
- 浏览器只保存稳定匿名身份、当前会话指针和智能体选择，不保存这两类聊天的正文或 SSH 终端编号。未发送草稿仅在当前页面内存中保留。
- 身份范围按后端地址、智能体、SSH 服务器配置编号划分。新建只更换 sessionId，不更换当前范围的 userId，旧会话仍在历史列表中。
- 刷新读取后端历史；切换智能体、切换服务器后读取各自的历史，不自动发送消息或执行命令。恢复已选择的会话后，后续消息继续使用同一个 sessionId。
- 会话列表默认显示最近 50 个，接口上限 100 个。已保存的当前会话即使不在最近列表中，仍按指针校验恢复，不悄悄切换到另一个会话。
- 消息每页最多 100 个存储片段，可加载更早消息。长正文按 Unicode 码点拆成适合现有 MySQL TEXT 的片段，多个片段在同一事务内保存；页面合并相邻的助手片段。
- 后端重启后，读取最近 100 个正文片段重建运行期上下文，继续使用现有 ADK 轻量裁剪策略：最近 4 个用户轮次、最多 20 个事件，助手上下文文本最多 2000 字符。页面历史不受这个模型上下文预算限制。
- 恢复只包含双方文字，不恢复旧 terminalSessionId、工具调用或命令，不重放历史操作。中断时可能只保存了问题；不会把未完成的半截回复存成完整答案。
- 数据库读写失败明确报错。请求持久会话时，元数据保存失败不会返回一个假成功编号；问题保存失败不运行模型。冷启动恢复失败不留下空的运行期快照。

## 两类能力

- 问答智能体 `100003` 显式关闭 `ssh-tools-enabled`，移除服务器技能包，保留原有百度搜索 MCP。无需终端即可聊天；网页发送时不带终端编号，后端也会忽略伪造附带的编号。
- SSH 运维智能体必须显式提供当前有效的服务端终端。界面未绑定时禁用发送，后端再次校验会话存在性。
- 工具优先使用 ADK ToolContext 内的明确绑定，不借用“全局最近终端”或其他聊天的唯一终端。没有 ToolContext 的旧 ReAct 直接调用仍保留其显式设置的 ThreadLocal 兼容路径。
- 运行期残留的问答终端绑定会清除；关闭或重连 Shell 不会删除聊天记录。

## 页面接口

所有新历史 GET 接口为 `dev` 本机访问，校验远端地址、Host 和 Origin，并设置 `Cache-Control: no-store`。

- `GET /api/v1/chat/sessions`：参数 `agentId`、`userId`、可选 `limit`。每个会话仅返回 `sessionId`、`title`、`updatedAt`、`messageCount`。
- `GET /api/v1/chat/messages`：参数 `agentId`、`userId`、`sessionId`、可选 `beforeId`、`limit`。返回 `messages`、`hasMore`、`nextBeforeId`；每条消息仅含 `id`、`role`、`content`、`createdAt`。查询时先校验会话所属范围，再在 SQL 中只选 user/assistant 行，之后才分页。
- `POST /api/v1/create_session`：新增可选 `newSession: true`，工作台以此创建独立持久会话；不带此字段的旧调用保持原默认行为。
- 智能体列表新增 `requiresTerminal` 布尔值。页面不获取模型密钥、完整模块配置、工具参数、系统提示词、token 统计或终端对象。

## 身份与旧数据

匿名身份只是当前单机工作台的记录分组，不是登录凭据或多用户鉴权。此次没有改登录、服务器用户隔离、服务器删除、监控采集或流程图历史。

清除浏览器站点数据、更换浏览器/设备、切换网页 origin 或后端地址后，原匿名身份可能无法找回；数据库记录不会因此被删除。当前没有账户登录供跨设备自动认领历史，不应直接公开部署这些接口。

旧页面没有保存随机 userId，且当前 ADK 流式正文此前可能根本未入库。不能保证恢复这部分旧聊天，也不能通过不加归属条件地扫描全部用户记录来“恢复”。

## 验证

- 前端 `npm test`：81 项通过。包括刷新恢复、稳定身份、新建不删旧会话、历史分页、问答与终端解耦、服务器范围切换、迟到响应、白名单、错误可见性，以及流程图/监控/终端原有浏览器回归。
- TypeScript 与生产构建通过。监控的 ECharts 懒加载包仍有原有体积提示，未修改其加载策略。
- 本次后端与相关 SSH/SFTP 范围：61 项通过。其中聊天新增 23 项，使用实际 ADK FunctionTool 适配器、轻量 Session 和 jOOQ SQL 生成器，不调用真实模型、SSH 或用户数据库。
- 单独扩大检查 `SshTerminalControllerTest`、`TerminalSessionPortTest`：5 项中有 4 项未通过。前者 3 项响应格式断言失败，后者 1 项 EOF/mock 输出断言失败；单独重跑可复现。其源码和测试本次均未修改，不据此宣称后端所有测试通过。
- 实际数据库事务提交、模型上游、真实服务器执行尚未联测。需要重启 `huassh-server` 加载配置和接口后实测。没有启动或占用用户的 1420 前端服务。
- `test-results/chat-history-{dark,light}-{1440,390,320}.png` 为正式本地 fixture 截图，不是真实会话数据。临时 Vite/HTTP 服务及其独立缓存由测试自动关闭/清理，正式回归文件保留。

## 本次文件

### hua-client

- `src/ChatPane.tsx`
- `src/chatHistory.ts`（新增）
- `src/agent.ts`
- `src/App.tsx`
- `src/App.css`
- `vite.config.ts`
- `tests/chat-history.test.mjs`（新增）
- `tests/workbench.test.mjs`
- `tests/proxy.test.mjs`
- `tests/diagram.test.mjs`（只补通用聊天历史 fixture，流程图业务未改）
- `tests/monitor.test.mjs`（只补通用聊天历史 fixture，监控业务未改）
- `docs/chat-history.md`（新增）

### huassh-server

- `huassh-server-api/src/main/java/cn/bugstack/ai/api/dto/AiAgentConfigResponseDTO.java`
- `huassh-server-api/src/main/java/cn/bugstack/ai/api/dto/CreateSessionRequestDTO.java`
- `huassh-server-api/src/main/java/cn/bugstack/ai/api/dto/ChatHistoryResponseDTO.java`（新增）
- `huassh-server-app/src/main/resources/agent/only-one-agent.yml`
- `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/agent/adapter/repository/IChatHistoryRepository.java`
- `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/agent/service/IChatService.java`
- `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/agent/service/chat/ChatService.java`
- `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/agent/service/chat/ChatHistoryService.java`（新增）
- `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/agent/service/armory/matter/tools/SshExecuteAdkTool.java`
- `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/agent/service/armory/matter/tools/SshSessionContextRegistry.java`
- `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/agent/service/armory/matter/tools/SubAgentDispatchTool.java`
- `huassh-server-infrastructure/src/main/java/cn/bugstack/ai/infrastructure/adapter/repository/ChatHistoryRepository.java`
- `huassh-server-infrastructure/src/main/java/cn/bugstack/ai/infrastructure/dao/ChatSessionDao.java`
- `huassh-server-infrastructure/src/main/java/cn/bugstack/ai/infrastructure/dao/ChatMessageDao.java`
- `huassh-server-trigger/src/main/java/cn/bugstack/ai/trigger/http/AgentServiceController.java`
- `huassh-server-trigger/src/main/java/cn/bugstack/ai/trigger/http/ChatHistoryController.java`（新增）
- `huassh-server-app/src/test/java/cn/bugstack/ai/test/api/ChatHistoryControllerTest.java`（新增）
- `huassh-server-app/src/test/java/cn/bugstack/ai/test/domain/agent/ChatHistoryServiceTest.java`（新增）
- `huassh-server-app/src/test/java/cn/bugstack/ai/test/domain/agent/ChatCapabilityTest.java`（新增）
- `huassh-server-app/src/test/java/cn/bugstack/ai/test/domain/agent/SshCapabilityToolTest.java`（新增）
- `huassh-server-app/src/test/java/cn/bugstack/ai/test/infrastructure/dao/ChatHistoryQueryTest.java`（新增）
