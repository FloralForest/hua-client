import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

let server;
let browser;
let url;
let cacheDir;

function installChatFixture(vite) {
  vite.middlewares.use("/api/v1/chat_stream", async (request, response) => {
    const buffers = [];
    for await (const chunk of request) buffers.push(chunk);
    const { message } = JSON.parse(Buffer.concat(buffers).toString());
    response.writeHead(200, { "Content-Type": message.startsWith("SSE") ? "text/event-stream; charset=UTF-8" : "application/x-ndjson; charset=UTF-8" });
    response.write(": heartbeat\r\n\r\n");
    if (message.startsWith("SSE")) {
      const send = (name, body, ending = "\r\n\r\n") => response.write(`event: ${name}\r\ndata: ${JSON.stringify(body)}${ending}`);
      const presentation = message === "SSE参数隐藏" || message === "SSE参数边界";
      const malformed = message === "SSE参数边界";
      const explanation = presentation ? "我先检查容器运行环境，再整理检查结果。\n\n" : "";
      send("status", { stage: "thinking", content: "内部状态不应显示", stateKey: "fixture-state" });
      if (explanation) send("text", { event: "text", content: explanation });
      await delay(100);
      send("tool_call", { event: "tool_call", toolCallId: "dispatch-1", toolName: "sshDiagnosisAgent",
        toolArgs: malformed ? '{"request":"hidden-invalid-json",' : presentation ? JSON.stringify({ request: "检查服务器是否安装了 Docker，并说明检查结果。", terminalSessionId: "hidden-session-id", config: { token: "hidden-token" } })
          : '{"request":"检查磁盘"}', status: "running" });
      const nested = { event: "tool_call", toolCallId: "nested-1", toolName: "executeCommand",
        toolArgs: JSON.stringify(malformed ? [{ command: "hidden-array-command", config: { token: "hidden-token" } }]
          : { command: presentation ? "hidden-shell-command --internal-option" : "df -h" }), status: "running", nested: true, sourceAgent: "sshDiagnosisAgent" };
      send("tool_call", nested);
      send("tool_call", nested);
      await delay(120);
      send("tool_result", { event: "tool_result", toolCallId: "nested-1", toolName: "executeCommand",
        content: malformed ? '[{"command":"hidden-result-command"' : presentation ? JSON.stringify({ success: false, command: "hidden-shell-command --internal-option", output: "未找到 Docker。", suggestion: "请确认是否需要安装。", config: { token: "hidden-token" } }) : "磁盘使用率 31%",
        status: message === "SSE工具失败" || presentation ? "error" : "success", nested: true, sourceAgent: "sshDiagnosisAgent" });
      send("tool_result", { event: "tool_result", toolCallId: "dispatch-1", toolName: "sshDiagnosisAgent",
        content: malformed ? JSON.stringify({ success: true, config: { request: "hidden-nested-request", token: "hidden-token" } })
          : presentation ? JSON.stringify({ success: true, result: "检查完成，当前未安装 Docker。", invocationId: "hidden-invocation-id" }) : "诊断完成", status: "success" });
      send("round_end", { event: "round_end", stage: "responding", stepInfo: { currentStep: 1, shouldContinue: false, totalToolCalls: 2 } });
      const reply = explanation + (presentation ? "## 检查结果\n\n服务器未安装 Docker。"
        : "## 服务器状态\n\n**磁盘正常**，使用率 31%。\n\n```sh\ndf -h\n```\n\n<script>window.__unsafeMarkdown = true</script>");
      const raw = Buffer.from(`event: text\r\ndata: ${JSON.stringify({ event: "text", content: reply.slice(explanation.length) })}\r\n\r\n`);
      const split = raw.indexOf(Buffer.from("服")) + 1;
      response.write(raw.subarray(0, split));
      await delay(20);
      response.write(raw.subarray(split));
      if (message === "SSE错误") {
        send("error", { event: "error", content: "模拟服务执行失败", stopReason: "error" });
      } else {
        // EOF 前没有空行，验证最后一个 SSE 事件仍能被正确消费。
        send("done", { event: "done", fullText: reply, totalSteps: 1, totalToolCalls: 2, stopReason: "finish" }, "");
      }
      response.end();
      return;
    }
    const event = (body) => JSON.stringify(body) + "\n";
    if (message === "等待分片") {
      await delay(1200);
      response.write(event({ event: "tool_call", content: "private-tool-data" }));
      await delay(240);
    }
    // 在中文字符的 UTF-8 编码中间切一刀，不能靠一次 JSON.parse 收完。
    const first = Buffer.from(event({ event: "text", content: "第一段", fullText: "第一段" }));
    const split = first.indexOf(Buffer.from("第")) + 1;
    response.write(first.subarray(0, split));
    await delay(25);
    response.write(first.subarray(split));
    if (message === "只停止等待") return;
    if (message === "中途断流") return response.end();
    await delay(400);
    if (response.destroyed) return;
    response.write(event({ event: "tool_result", content: "private-tool-data" }));
    response.write(event({ event: "text", content: "第二段", fullText: "第一段第二段" }));
    response.end(JSON.stringify({ event: "done", content: "第一段第二段" }));
  });
}

before(async () => {
  // 浏览器回归使用独立缓存，不与另一个测试进程或用户的 Vite 开发服务争用依赖预构建。
  cacheDir = await mkdtemp(join(tmpdir(), "huassh-workbench-test-"));
  server = await createServer({
    cacheDir,
    logLevel: "silent", server: { host: "127.0.0.1", port: 0, hmr: false },
    plugins: [{ name: "test-chat-stream", configureServer: installChatFixture }],
  });
  await server.listen();
  url = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
});

after(async () => {
  await browser?.close();
  await server?.close();
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
});

async function open(options = {}) {
  const context = await browser.newContext({ viewport: options.viewport ?? { width: 1440, height: 900 } });
  // 功能栏键盘 End 现在会选中流程图；旧 SSH 回归也不应因此访问外部编辑器。
  await context.route("https://embed.diagrams.net/**", (route) => route.fulfill({ contentType: "text/html", body:
    `<script>addEventListener('message',e=>{try{const m=JSON.parse(e.data);if(m.action==='load')parent.postMessage(JSON.stringify({event:'load',xml:m.xml}),e.origin)}catch{}});setTimeout(()=>parent.postMessage(JSON.stringify({event:'init'}),${JSON.stringify(url)}),50)</script>` }));
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  const calls = [];
  const sessions = new Map();
  const managedProfiles = new Map();
  const terminalSessions = new Map();
  let agentQueries = 0;
  let disconnectFailures = options.failDisconnect ? 1 : 0;
  let shellClosed = false;
  let reads = 0;
  const terminalMetrics = { reading: 0, maxReading: 0 };
  const sshFixture = { connectionName: "测试终端 A", host: "example.test", port: 22, username: "tester", authType: 1, status: 0 };
  if (options.terminal) {
    managedProfiles.set("host-a", { ...sshFixture, connectionId: "host-a" });
    managedProfiles.set("host-b", { ...sshFixture, connectionId: "host-b", connectionName: "测试终端 B" });
  }
  page.on("pageerror", (error) => errors.push(error.message));
  if (!options.managed) {
    await page.addInitScript(() => localStorage.setItem("huassh:connection-source:v1", "local"));
  }
  if (options.legacyAgentUrl) {
    await page.addInitScript((value) => localStorage.setItem("huassh:agent-url:v1", value), options.legacyAgentUrl);
  }
  if (options.streamChunks) {
    await page.addInitScript((value) => localStorage.setItem("huassh:agent-url:v2", value), url);
  }
  await context.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const endpoint = new URL(request.url());
    const path = endpoint.pathname.split("/").at(-1);
    const body = request.postDataJSON();
    const connectionId = endpoint.searchParams.get("connectionId");
    const sessionId = endpoint.searchParams.get("sessionId");
    calls.push({ path, body, origin: endpoint.origin, method: request.method(), connectionId, sessionId,
      remotePath: endpoint.searchParams.get("path") });
    let data;
    if (path === "connection_list") data = [...managedProfiles.values()];
    else if (path === "get_connection") data = managedProfiles.get(connectionId);
    else if (path === "create_connection" || path === "update_connection") {
      if (body.connectionName === "后端拒绝") {
        return route.fulfill({ status: 200, headers, json: { code: "0002", info: "服务端拒绝测试请求。" } });
      }
      const { connectionName, host, port, username, authType, connectTimeout, keepaliveInterval,
        startupCommand, compression, strictHostKeyCheck } = body;
      const id = body.connectionId || `managed-${managedProfiles.size + 1}`;
      data = { connectionId: id, connectionName, host, port, username, authType,
        status: managedProfiles.get(id)?.status ?? 0, connectTimeout, keepaliveInterval,
        startupCommand, compression, strictHostKeyCheck };
      managedProfiles.set(id, data);
    }
    else if (path === "connect" || path === "disconnect") {
      if (path === "disconnect" && disconnectFailures-- > 0) {
        return route.fulfill({ status: 200, headers, json: { code: "0001", info: "服务端未确认断开。" } });
      }
      if (options.failConnect && path === "connect") {
        return route.fulfill({ status: 200, headers, json: { code: "0001", info: "服务端无法完成 SSH 认证。" } });
      }
      managedProfiles.get(connectionId).status = path === "connect" ? 1 : 0;
    }
    else if (path === "delete_connection") managedProfiles.delete(connectionId);
    else if (path === "open") {
      assert.equal(managedProfiles.get(body.connectionId).status, 1);
      if (options.openDelay) await delay(options.openDelay);
      shellClosed = false;
      reads = 0;
      const id = body.connectionId === "host-b" ? "pty-b" : "pty-a";
      terminalSessions.set(id, body.connectionId);
      data = { sessionId: id, connectionId: body.connectionId, initialOutput: "\x1b[32m连接就绪\x1b[0m\r\n" };
    }
    else if (path === "read") {
      assert.ok(terminalSessions.has(sessionId));
      terminalMetrics.reading++;
      terminalMetrics.maxReading = Math.max(terminalMetrics.maxReading, terminalMetrics.reading);
      const first = ++reads === 1;
      // 故意让读请求比轮询间隔慢，验证不会有并发消费输出的请求。
      await delay(350);
      terminalMetrics.reading--;
      data = { output: shellClosed ? "\r\n远端最后输出\r\n" : first ? "ready$ " : "", closed: shellClosed };
    }
    else if (path === "write") {
      assert.ok(terminalSessions.has(body.sessionId));
      if (options.failWrite) return route.fulfill({ status: 200, headers, json: { code: "0001", info: "写入未确认。" } });
      if (options.closeRemotely && body.input === "\r") shellClosed = true;
    }
    else if (path === "resize") assert.ok(terminalSessions.has(body.sessionId));
    else if (path === "close") {
      assert.ok(terminalSessions.has(sessionId));
      if (options.failClose) return route.fulfill({ status: 200, headers, json: { code: "0001", info: "服务端未确认关闭。" } });
    }
    else if (path === "files") {
      assert.equal(request.method(), "GET");
      assert.equal(managedProfiles.get(connectionId)?.status, 1);
      const requested = endpoint.searchParams.get("path");
      if (requested === "/denied") return route.fulfill({ status: 200, headers, json: { code: "0002", info: "没有权限读取该目录。" } });
      const root = connectionId === "host-b" ? "/srv" : "/root";
      const path = requested === "." ? root : requested;
      const entries = path.endsWith("/projects") ? [{ name: "README.md", kind: "file", size: 128 }] : [
        { name: "projects", kind: "directory", size: null }, { name: "部署记录.txt", kind: "file", size: 64 }, { name: "a b's.txt", kind: "file", size: 12 },
      ];
      await delay(options.directoryDelay ?? 60);
      data = { path, parent: path === "/" ? null : path.slice(0, path.lastIndexOf("/")) || "/", entries, truncated: false };
    }
    else if (path === "query_ai_agent_config_list") {
      if (options.failAgentOnce && ++agentQueries === 1) return route.fulfill({ status: 200, headers,
        contentType: "text/html", body: "<!doctype html><html><body>Vite fallback</body></html>" });
      data = options.emptyAgents ? [] : [
      { agentId: "diagram-fixture", agentName: "流程图助手" },
      { agentId: "chat-fixture", agentName: "通用聊天助手", privateConfig: "ignored" },
      ];
    }
    else if (path === "create_session") {
      if (!sessions.has(body.userId)) sessions.set(body.userId, `session-${sessions.size + 1}`);
      data = { sessionId: sessions.get(body.userId) };
    }
    else if (path === "chat_stream") {
      if (options.streamChunks) return route.continue();
      const reply = "测试回复：命令没有自动执行。";
      return route.fulfill({ status: 200, headers, contentType: "application/x-ndjson; charset=utf-8",
        body: JSON.stringify({ event: "done", content: reply }) + "\n" });
    }
    else throw new Error("Unexpected fixture call: " + path);
    return route.fulfill({ status: 200, headers, json: { code: "0000", data } });
  });
  if (options.tauri) {
    await page.addInitScript(() => {
      const callbacks = new Map();
      let cursor = 0;
      let stream;
      window.sshCalls = [];
      window.isTauri = true;
      window.__TAURI_INTERNALS__ = {
        transformCallback(callback) { callbacks.set(++cursor, callback); return cursor; },
        unregisterCallback(id) { callbacks.delete(id); },
        async invoke(name, args) {
          window.sshCalls.push({ name, host: args.host, id: args.id, data: args.data, cols: args.cols, rows: args.rows, target: args.target, path: args.path, file: args.name });
          if (name === "ssh_connect") {
            stream = callbacks.get(args.onEvent.id);
            stream({ index: 0, message: { kind: "output", bytes: [...new TextEncoder().encode("mock-ssh$ ")] } });
          } else if (name === "ssh_disconnect") {
            stream({ index: 1, message: { kind: "closed", code: 0 } });
            stream({ index: 2, end: true });
          } else if (name === "sftp_list") {
            return args.path === "/home/tester/projects"
              ? { path: args.path, parent: "/home/tester", entries: [], truncated: false }
              : { path: "/home/tester", parent: "/home", truncated: false, entries: [
                { name: "projects", kind: "directory", size: null },
                { name: "报告.txt", kind: "file", size: 32 },
              ] };
          } else if (name === "sftp_upload") {
            return { name: "notes.txt", bytes: 128 };
          } else if (name === "sftp_download") {
            return { name: args.name, bytes: 32 };
          }
        },
      };
    });
  }
  await page.goto(url);
  return { page, calls, terminalMetrics, close: async () => { await context.close(); assert.deepEqual(errors, []); } };
}

test("旧默认地址迁移到 HuaSSH 后端，手动配置的其他地址保持不变", async () => {
  for (const [legacyAgentUrl, expected] of [
    ["http://127.0.0.1:8091", new URL(url).origin],
    ["http://127.0.0.1:8200", "http://127.0.0.1:8200"],
  ]) {
    const app = await open({ legacyAgentUrl });
    try {
      await readyAgent(app.page);
      assert.equal(app.calls.find((call) => call.path === "query_ai_agent_config_list").origin, expected);
    } finally { await app.close(); }
  }
});

async function addProfile(page, name = "测试服务器") {
  await page.locator("#left-sidebar").getByRole("button", { name: "添加服务器", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("名称").fill(name);
  await dialog.getByLabel("主机", { exact: true }).fill("127.0.0.1");
  await dialog.getByLabel("用户名").fill("tester");
  await dialog.getByRole("button", { name: "保存" }).click();
  await page.locator(".profile-row").getByText(name, { exact: true }).waitFor();
}

async function readyAgent(page) {
  // 元素尚未挂载时不能把 !undefined 当成已就绪，否则测试会抢在列表请求发出前读取记录。
  await page.waitForFunction(() => {
    const select = document.querySelector('[aria-label="选择智能体"]');
    return select instanceof HTMLSelectElement && !select.disabled && !!select.value;
  });
}

async function profileAction(page, name, action) {
  await showServers(page);
  await page.getByRole("button", { name: `${action} ${name}`, exact: true }).click();
}

async function showServers(page) {
  await page.waitForFunction(() => document.querySelector(".workspace")?.getAttribute("data-narrow") === String(innerWidth < 820));
  const tab = page.getByRole("tab", { name: "服务器", exact: true });
  if (!await page.locator("#left-sidebar").isVisible() || await tab.getAttribute("aria-selected") !== "true") await tab.click();
}

async function connectProfile(page, name) {
  await showServers(page);
  const row = name ? page.locator(".profile-row").filter({ has: page.getByText(name, { exact: true }) })
    : page.locator(".profile-row.chosen");
  await row.getByRole("button", { name: /^连接 / }).click();
}

async function closeProfile(page) {
  await showServers(page);
  await page.locator('.profile-row[data-active="true"] .profile-connect').click();
}

async function waitForConnect(page) {
  await showServers(page);
  await page.locator(".profile-row.chosen").getByRole("button", { name: /^连接 / }).waitFor();
}

test("服务器配置支持增改查删，保存后重载，浏览器不会发起 SSH", async () => {
  const app = await open();
  try {
    await addProfile(app.page);
    assert.equal(await app.page.getByRole("button", { name: "连接 测试服务器", exact: true }).isDisabled(), true);
    await profileAction(app.page, "测试服务器", "编辑");
    await app.page.getByRole("dialog").getByLabel("名称").fill("更新后的服务器");
    await app.page.getByRole("dialog").getByLabel("端口").fill("2222");
    await app.page.getByRole("dialog").getByRole("button", { name: "保存" }).click();
    await app.page.reload();
    await app.page.locator(".profile-row").getByText("tester@127.0.0.1:2222", { exact: true }).waitFor();
    const storage = await app.page.evaluate(() => JSON.parse(localStorage.getItem("huassh:profiles:v1")));
    assert.deepEqual(Object.keys(storage[0]).sort(), ["host", "id", "name", "port", "username"]);
    await app.page.getByRole("textbox", { name: "搜索服务器" }).fill("不存在");
    await app.page.getByText("没有匹配的服务器").waitFor();
    await app.page.getByRole("textbox", { name: "搜索服务器" }).fill("");
    await profileAction(app.page, "更新后的服务器", "删除");
    await app.page.getByRole("dialog").getByRole("button", { name: "删除", exact: true }).click();
    await app.page.getByText("暂无 SSH 连接").waitFor();
  } finally { await app.close(); }
});

async function fillManaged(page, name) {
  await page.locator("#left-sidebar").getByRole("button", { name: "添加服务器", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("名称").fill(name);
  await dialog.getByLabel("主机", { exact: true }).fill("host.example");
  await dialog.getByLabel("用户名").fill("tester");
  await dialog.getByRole("button", { name: "认证", exact: true }).click();
  await dialog.getByLabel("SSH 密码").fill("synthetic-password");
  await dialog.getByRole("button", { name: "高级选项", exact: true }).click();
  await dialog.getByLabel("连接超时（秒）").fill("25");
  return dialog;
}

test("服务端连接走 HTTP：写入、重载、查询详情、留空凭据、连接、断开和删除", async () => {
  const app = await open({ managed: true });
  const { page, calls } = app;
  try {
    const form = await fillManaged(page, "服务端测试");
    await form.getByRole("button", { name: "保存" }).click();
    await form.waitFor({ state: "hidden" });
    await page.reload();
    const row = page.locator(".profile-row");
    await row.getByText("服务端测试", { exact: true }).waitFor();
    const write = calls.find((call) => call.path === "create_connection");
    assert.equal(write.origin, new URL(url).origin);
    assert.equal(write.body.password, "synthetic-password");
    assert.equal(write.body.connectTimeout, 25);
    assert.equal(write.body.strictHostKeyCheck, true);
    assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes("synthetic-password")), false);
    assert.equal(await page.evaluate(() => localStorage.getItem("huassh:profiles:v1")), null);

    await profileAction(page, "服务端测试", "编辑");
    const edit = page.getByRole("dialog");
    await edit.getByRole("button", { name: "高级选项" }).click();
    assert.equal(await edit.getByLabel("连接超时（秒）").inputValue(), "25");
    await edit.getByRole("button", { name: "认证", exact: true }).click();
    assert.equal(await edit.getByLabel("SSH 密码").inputValue(), "");
    await edit.getByRole("button", { name: "保存" }).click();
    await edit.waitFor({ state: "hidden" });
    assert.equal("password" in calls.find((call) => call.path === "update_connection").body, false);

    await connectProfile(page);
    await row.getByText("当前终端", { exact: true }).waitFor();
    assert.equal(calls.find((call) => call.path === "connect").connectionId, "managed-1");
    await closeProfile(page);
    assert.equal(await page.getByRole("button", { name: "连接 服务端测试", exact: true }).isEnabled(), true);
    await row.getByText("未连接", { exact: true }).waitFor();
    assert.equal(calls.filter(({ path }) => path === "disconnect").length, 1);
    assert.equal(await row.locator(".profile-menu").count(), 0);
    await profileAction(page, "服务端测试", "删除");
    await page.getByRole("dialog").getByRole("button", { name: "删除", exact: true }).click();
    await page.getByText("暂无 SSH 连接").waitFor();
    assert.equal(calls.find((call) => call.path === "delete_connection").method, "POST");
  } finally { await app.close(); }
});

async function waitForCall(calls, predicate) {
  for (let i = 0; i < 100; i++) {
    const call = calls.find(predicate);
    if (call) return call;
    await delay(25);
  }
  assert.fail("未收到预期的终端请求");
}

test("浏览器接入服务端终端：打开、输出、输入顺序、尺寸、关闭相互独立", async () => {
  const app = await open({ managed: true, terminal: true });
  const { page, calls, terminalMetrics } = app;
  const rows = page.locator(".xterm-rows");
  try {
    await connectProfile(page);
    await rows.getByText("连接就绪").waitFor();
    await rows.getByText("ready$").waitFor();
    const lifecycle = calls.filter(({ path }) => ["connect", "open", "read"].includes(path));
    assert.deepEqual(lifecycle.slice(0, 3).map(({ path }) => path), ["connect", "open", "read"]);
    const { body } = lifecycle[1];
    assert.equal(body.connectionId, "host-a");
    assert.ok(body.cols > 0 && body.rows > 0);

    await page.locator(".profile-row").getByText("测试终端 B").click();
    assert.equal(await page.locator(".terminal-tab-label").textContent(), "测试终端 A");
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.insertText("中文");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Control+c");
    await waitForCall(calls, ({ path, body }) => path === "write" && body.input === "\x03");
    assert.deepEqual(calls.filter(({ path }) => path === "write").map(({ body }) => body.input),
      ["中文", "\x1b[A", "\x03"]);
    await page.getByRole("separator", { name: "调整 AI 助手宽度" }).press("End");
    await waitForCall(calls, ({ path, body: size }) => path === "resize" && size.cols !== body.cols);
    assert.equal(terminalMetrics.maxReading, 1);

    await closeProfile(page);
    await waitForConnect(page);
    const count = calls.filter(({ path }) => path === "read").length;
    await delay(650);
    assert.equal(calls.filter(({ path }) => path === "read").length, count);
    assert.equal(calls.filter(({ path }) => path === "close").length, 1);
    assert.equal(calls.filter(({ path }) => path === "disconnect").length, 1);
    assert.equal(calls.filter(({ path }) => path === "exec").length, 0);
    await page.locator(".profile-row").getByText("测试终端 A").click();
    await connectProfile(page);
    await rows.getByText("ready$").waitFor();
    assert.equal(calls.filter(({ path }) => path === "connect").length, 2);
    await closeProfile(page);
    await waitForConnect(page);
  } finally { await app.close(); }
});

test("AI 对话绑定真实终端，侧栏选择不改去向，关闭后不再携带旧会话", async () => {
  const app = await open({ managed: true, terminal: true });
  const { page, calls } = app;
  try {
    await connectProfile(page);
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await page.getByText("已连接终端 · 测试终端 A", { exact: true }).waitFor();
    // B 仅是侧栏选中项；实际 Shell 仍是 A，不能错绑 connectionId。
    await page.locator(".profile-row").getByText("测试终端 B").click();
    const input = page.getByRole("textbox", { name: "AI 对话输入" });
    await input.fill("检查服务器状态");
    await page.getByRole("button", { name: "发送消息" }).click();
    await page.locator(".message-assistant").waitFor();
    const bound = calls.filter(({ path }) => path === "chat_stream").at(-1).body;
    assert.equal(bound.terminalSessionId, "pty-a");
    assert.notEqual(bound.sessionId, bound.terminalSessionId);
    assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes("pty-a")), false);
    // 隐藏面板不关闭终端，也不丢失绑定。
    await page.getByRole("button", { name: "终端显示切换" }).click();
    await page.getByText("已连接终端 · 测试终端 A", { exact: true }).waitFor();
    await page.getByRole("button", { name: "终端显示切换" }).click();
    await closeProfile(page);
    await page.getByText("未绑定服务端终端", { exact: true }).waitFor();
    await input.fill("普通聊天");
    await page.getByRole("button", { name: "发送消息" }).click();
    await page.locator(".message-assistant").waitFor();
    const unbound = calls.filter(({ path }) => path === "chat_stream").at(-1).body;
    assert.equal(Object.hasOwn(unbound, "terminalSessionId"), false);
    assert.notEqual(unbound.sessionId, bound.sessionId);
    assert.equal(calls.filter(({ path }) => path === "write" || path === "exec").length, 0);
  } finally { await app.close(); }
});

test("服务端 Shell 退出时保留最后输出并停止轮询，不主动断开 SSH", async () => {
  const app = await open({ managed: true, terminal: true, closeRemotely: true, viewport: { width: 390, height: 844 } });
  const { page, calls } = app;
  const rows = page.locator(".xterm-rows");
  try {
    await connectProfile(page);
    await rows.getByText("ready$").waitFor();
    await page.locator(".xterm-helper-textarea").press("Enter");
    await rows.getByText("远端最后输出").waitFor();
    await rows.getByText("[终端会话已结束]").waitFor();
    await showServers(page);
    await page.getByRole("button", { name: "断开 测试终端 A", exact: true }).waitFor();
    const count = calls.filter(({ path }) => path === "read").length;
    await delay(650);
    assert.equal(calls.filter(({ path }) => path === "read").length, count);
    assert.equal(calls.filter(({ path }) => path === "disconnect" || path === "close").length, 0);
  } finally { await app.close(); }
});

test("终端写入未确认时暂停后续按键，不重发", async () => {
  const app = await open({ managed: true, terminal: true, failWrite: true });
  const { page, calls } = app;
  try {
    await connectProfile(page);
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type("abc");
    await page.locator(".terminal-error").getByText(/输入已暂停/).waitFor();
    assert.deepEqual(calls.filter(({ path }) => path === "write").map(({ body }) => body.input), ["a"]);
    await closeProfile(page);
    await waitForConnect(page);
  } finally { await app.close(); }
});

test("服务端业务报错保留弹窗，连接失败不标记成功，设置能探测 HTTP 服务", async () => {
  const app = await open({ managed: true, failConnect: true, viewport: { width: 390, height: 844 } });
  const { page } = app;
  try {
    await page.getByRole("button", { name: "左侧栏显示切换", exact: true }).click();
    const form = await fillManaged(page, "后端拒绝");
    await form.getByRole("button", { name: "保存" }).click();
    await form.getByRole("alert").getByText("服务端拒绝测试请求。").waitFor();
    await form.getByRole("button", { name: "基本信息" }).click();
    await form.getByLabel("名称").fill("可保存的连接");
    await form.getByRole("button", { name: "保存" }).click();
    await form.waitFor({ state: "hidden" });
    await page.locator(".profile-row").getByText("可保存的连接", { exact: true }).click();
    await connectProfile(page);
    await page.locator(".terminal-error").getByText("服务端无法完成 SSH 认证。", { exact: false }).waitFor();
    assert.equal(await page.locator(".profile-row").getByText("已连接", { exact: true }).count(), 0);
    await page.getByRole("button", { name: "服务设置", exact: true }).first().click();
    const settings = page.getByRole("dialog");
    await settings.getByRole("button", { name: "测试连接" }).click();
    await settings.getByText("SSH 服务可用").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally { await app.close(); }
});

test("AI 左用户右，普通 Enter 换行，同一会话复用，选择 Agent 后新建", async () => {
  const app = await open();
  try {
    await readyAgent(app.page);
    const input = app.page.getByRole("textbox", { name: "AI 对话输入" });
    await input.fill("第一行");
    await input.press("Enter");
    await input.press("Control+Enter");
    await app.page.locator(".message-assistant").getByText("测试回复：命令没有自动执行。").waitFor();
    assert.equal(app.calls.filter((x) => x.path === "chat_stream")[0].body.agentId, "chat-fixture");
    await input.fill("第二条消息");
    await app.page.getByRole("button", { name: "发送消息" }).click();
    await app.page.waitForFunction(() => document.querySelectorAll(".message-assistant").length === 2);
    const sent = app.calls.filter((x) => x.path === "chat_stream").map((x) => x.body);
    assert.equal(sent[0].sessionId, sent[1].sessionId);
    assert.deepEqual(Object.keys(sent[0]).sort(), ["agentId", "message", "sessionId", "userId"]);
    const hi = await app.page.locator(".message-assistant .message-text").first().boundingBox();
    const mine = await app.page.locator(".message-user .message-text").first().boundingBox();
    assert(hi.x < mine.x);
    await app.page.getByRole("combobox", { name: "选择智能体" }).selectOption("diagram-fixture");
    await input.fill("切换后的消息");
    await app.page.getByRole("button", { name: "发送消息" }).click();
    await app.page.locator(".message-assistant").getByText("流程图助手").waitFor();
    assert.equal(app.calls.filter((x) => x.path === "create_session").length, 2);
    const switched = app.calls.filter((x) => x.path === "chat_stream").at(-1).body;
    assert.notEqual(switched.userId, sent[0].userId);
    assert.notEqual(switched.sessionId, sent[0].sessionId);
    await app.page.getByRole("button", { name: "新建对话", exact: true }).click();
    assert.equal(await app.page.locator(".message").count(), 0);
    await input.fill("新对话消息");
    await app.page.getByRole("button", { name: "发送消息" }).click();
    await app.page.locator(".message-assistant").getByText("流程图助手").waitFor();
    const fresh = app.calls.filter((x) => x.path === "chat_stream").at(-1).body;
    assert.notEqual(fresh.userId, switched.userId);
    assert.notEqual(fresh.sessionId, switched.sessionId);
  } finally { await app.close(); }
});

test("流式对话逐段显示中文、实际工具阶段和耗时，并去重累计文本", async () => {
  const app = await open({ streamChunks: true });
  try {
    const { page } = app;
    page.setDefaultTimeout(6000);
    await page.getByRole("textbox", { name: "AI 对话输入" }).fill("等待分片");
    await page.getByRole("button", { name: "发送消息" }).click();
    const progress = page.locator(".chat-wait");
    await progress.getByText("等待智能体回复").waitFor();
    await progress.locator(".chat-elapsed[aria-label='已等待 1 秒']").waitFor();
    await progress.getByText("工具处理中").waitFor();
    const reply = page.locator(".message-assistant .message-text");
    await page.locator(".chat-transcript").getByText("第一段", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "停止等待" }).isVisible(), true);
    await page.locator(".chat-transcript").getByText("第一段第二段", { exact: true }).waitFor();
    await progress.waitFor({ state: "hidden" });
    assert.equal(await reply.count(), 1);
    assert.equal(await page.getByText("private-tool-data").count(), 0);
  } catch (error) {
    throw new Error(await app.page.locator(".chat-transcript").innerText(), { cause: error });
  } finally { await app.close(); }
});

test("流式断线或主动停止保留部分内容，不自动重发", async () => {
  for (const [message, error] of [["中途断流", "回复中断，未收到完成事件。"], ["只停止等待", "已停止等待。"]]) {
    const app = await open({ streamChunks: true });
    try {
      const { page } = app;
      page.setDefaultTimeout(6000);
      await page.getByRole("textbox", { name: "AI 对话输入" }).fill(message);
      await page.getByRole("button", { name: "发送消息" }).click();
      const reply = page.locator(".message-assistant .message-text");
      await page.locator(".chat-transcript").getByText("第一段", { exact: true }).waitFor();
      if (message === "只停止等待") await page.getByRole("button", { name: "停止等待" }).click();
      await page.locator(".chat-transcript").getByText(error, { exact: true }).waitFor();
      assert.equal((await reply.textContent()).trim(), "第一段");
      assert.equal(app.calls.filter(({ path }) => path === "chat_stream").length, 1);
    } catch (error) {
      throw new Error(await app.page.locator(".chat-transcript").innerText(), { cause: error });
    } finally { await app.close(); }
  }
});

test("桌面桥转发终端输入输出，断开回到空闲；AI 消息不调用 SSH", async () => {
  const app = await open({ tauri: true });
  try {
    await addProfile(app.page);
    await connectProfile(app.page);
    await app.page.locator(".xterm-rows").getByText("mock-ssh$").waitFor();
    await app.page.getByText("SSH 进程运行中", { exact: true }).waitFor();
    await app.page.keyboard.type("pwd");
    await app.page.keyboard.press("Enter");
    await app.page.waitForFunction(() => window.sshCalls.filter((item) => item.name === "ssh_write").map((item) => item.data).join("").includes("pwd\r"));
    const input = app.page.getByRole("textbox", { name: "AI 对话输入" });
    await input.fill("只是问问题");
    await app.page.getByRole("button", { name: "发送消息" }).click();
    await app.page.locator(".message-assistant").waitFor();
    assert.deepEqual(await app.page.evaluate(() => window.sshCalls.filter((item) => item.name === "ssh_write").map((item) => item.data).join("")), "pwd\r");
    await closeProfile(app.page);
    await app.page.locator(".footer-session").getByText("SSH 未连接", { exact: true }).waitFor();
  } finally { await app.close(); }
});

test("窄屏能切换三栏，输入区不溢出", async () => {
  const app = await open({ viewport: { width: 390, height: 844 } });
  try {
    await app.page.getByRole("button", { name: "左侧栏显示切换", exact: true }).click();
    await addProfile(app.page, "移动端测试");
    await app.page.locator(".profile-row").getByText("移动端测试", { exact: true }).click();
    await app.page.locator(".terminal-pane").waitFor();
    await app.page.getByRole("button", { name: "AI 助手显示切换", exact: true }).click();
    await app.page.getByRole("textbox", { name: "AI 对话输入" }).waitFor();
    assert.equal(await app.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally { await app.close(); }
});

test("两侧分隔条可拖拽或键盘调整，面板能独立隐藏并恢复宽度", async () => {
  const app = await open({ viewport: { width: 1280, height: 820 } });
  try {
    const { page } = app;
    const left = page.locator("#left-sidebar");
    const right = page.locator("#right-sidebar");
    const terminal = page.locator("#terminal-panel");
    const width = (panel) => panel.evaluate((element) => element.getBoundingClientRect().width);
    const rightWidth = await width(right);
    const handle = page.getByRole("separator", { name: "调整 AI 助手宽度" });
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 100);
    await page.mouse.down();
    await page.mouse.move(box.x - 84, box.y + 100, { steps: 6 });
    await page.mouse.up();
    assert.ok(await width(right) > rightWidth + 70);
    const leftWidth = await width(left);
    await page.getByRole("separator", { name: "调整左侧栏宽度" }).press("ArrowRight");
    assert.equal(await width(left), leftWidth + 16);
    const resized = await width(right);
    const chatToggle = page.getByRole("button", { name: "AI 助手显示切换" });
    await page.getByRole("textbox", { name: "AI 对话输入" }).fill("保留的草稿");
    await chatToggle.click();
    await right.waitFor({ state: "hidden" });
    assert.ok(await terminal.isVisible() && await left.isVisible());
    await chatToggle.click();
    assert.equal(await width(right), resized);
    assert.equal(await page.getByRole("textbox", { name: "AI 对话输入" }).inputValue(), "保留的草稿");
    assert.equal(await page.locator("#activity-bar").count(), 1);
    await page.getByRole("button", { name: "终端显示切换" }).click();
    await terminal.waitFor({ state: "hidden" });
    assert.ok(await left.isVisible() && await right.isVisible());
    await page.getByRole("button", { name: "左侧栏显示切换" }).click();
    assert.ok(!(await left.isVisible()) && await right.isVisible());
  } finally { await app.close(); }
});

test("运行中的 xterm 同步主题和尺寸，收起或切换主题不重连", async () => {
  const app = await open({ tauri: true });
  try {
    const { page } = app;
    await addProfile(page);
    await connectProfile(page);
    await page.locator(".xterm-rows").getByText("mock-ssh$").waitFor();
    assert.match(await page.locator(".terminal-location code").getAttribute("title"), /test(er)?@127.0.0.1/);
    const background = () => page.locator(".xterm-viewport").evaluate((element) => getComputedStyle(element).backgroundColor);
    assert.equal(await background(), "rgb(11, 12, 14)");
    const foreground = () => page.locator(".xterm-rows").getByText("mock-ssh$").evaluate((element) => getComputedStyle(element).color);
    const darkText = await foreground();
    await page.getByRole("button", { name: "切换主题" }).click();
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".xterm-viewport")).backgroundColor === "rgb(252, 252, 253)");
    await page.waitForFunction((before) => getComputedStyle(document.querySelector(".xterm-rows span")).color !== before, darkText);
    await page.getByRole("separator", { name: "调整 AI 助手宽度" }).press("End");
    await page.waitForFunction(() => window.sshCalls.some(({ name, cols }) => name === "ssh_resize" && cols > 0));
    await page.getByRole("button", { name: "终端显示切换" }).click();
    await page.locator("#terminal-panel").waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "终端显示切换" }).click();
    await page.locator(".xterm-rows").getByText("mock-ssh$").waitFor();
    assert.equal(await background(), "rgb(252, 252, 253)");
    assert.deepEqual(await page.evaluate(() => window.sshCalls.filter(({ name }) => /ssh_(connect|disconnect)/.test(name)).map(({ name }) => name)), ["ssh_connect"]);
    await page.reload();
    await page.locator('.workspace[data-theme="light"]').waitFor();
  } finally { await app.close(); }
});

test("文件目录导航和 SFTP 传输只走显式桌面命令", async () => {
  const app = await open({ tauri: true });
  try {
    const { page } = app;
    await addProfile(page, "传输测试");
    assert.deepEqual(await page.evaluate(() => window.sshCalls), []);
    await page.getByRole("tab", { name: "文件目录", exact: true }).click();
    await page.getByRole("button", { name: "projects", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="远程目录路径"]').value === "/home/tester/projects");
    await page.getByRole("button", { name: "上一级", exact: true }).click();
    await page.getByRole("button", { name: "下载 报告.txt", exact: true }).click();
    await page.locator(".transfer-history").getByText("报告.txt").waitFor();
    await page.getByRole("button", { name: "上传文件" }).click();
    await page.locator(".transfer-history").getByText("notes.txt").waitFor();
    const calls = await page.evaluate(() => window.sshCalls);
    assert.deepEqual(calls.map(({ name, path }) => [name, path]), [
      ["sftp_list", "."], ["sftp_list", "/home/tester/projects"],
      ["sftp_download", "/home/tester"], ["sftp_upload", "/home/tester"], ["sftp_list", "/home/tester"],
    ]);
    assert.deepEqual(calls[2].target, { host: "127.0.0.1", port: 22, username: "tester" });
    assert.equal(calls[2].file, "报告.txt");
    assert.ok(app.calls.every(({ path }) => path === "query_ai_agent_config_list"));
  } finally { await app.close(); }
});

test("标准 SSE 对齐 2-11：嵌套工具去重、状态步骤、Markdown 和完成事件", async () => {
  for (const message of ["SSE正常", "SSE工具失败"]) {
    const app = await open({ streamChunks: true });
    try {
      const { page } = app;
      await readyAgent(page);
      await page.getByLabel("AI 对话输入").fill(message);
      await page.getByRole("button", { name: "发送消息" }).click();
      await page.locator(".message-assistant h2").getByText("服务器状态", { exact: true }).waitFor();
      await page.locator(".chat-wait").waitFor({ state: "hidden" });
      assert.equal(await page.locator(".tool-item").count(), 2);
      assert.equal(await page.getByText("内部状态不应显示").count(), 0);
      assert.equal(await page.locator(".message-summary").getByText("1 步", { exact: true }).count(), 1);
      assert.equal(await page.locator(".message-summary").getByText("2 个工具", { exact: true }).count(), 1);
      const nested = page.locator(".tool-item").filter({ hasText: "executeCommand" });
      await nested.locator("summary").click();
      await nested.locator(".tool-source").getByText("sshDiagnosisAgent", { exact: true }).waitFor();
      assert.equal(await nested.locator("pre").filter({ hasText: "df -h" }).count(), 0);
      assert.equal(await page.locator(".tool-trace").getByText("参数", { exact: true }).count(), 0);
      const dispatch = page.locator(".tool-item").filter({ hasText: "sshDiagnosisAgent" }).first();
      await dispatch.locator("summary").click();
      await dispatch.locator(".tool-description").getByText("检查磁盘", { exact: true }).waitFor();
      await nested.getByText("磁盘使用率 31%", { exact: true }).waitFor();
      assert.equal(await nested.getAttribute("data-status"), message === "SSE工具失败" ? "error" : "success");
      assert.equal(await page.locator(".markdown-body pre code").textContent(), "df -h\n");
      assert.equal(await page.evaluate(() => window.__unsafeMarkdown), undefined);
      assert.equal(await page.locator(".markdown-body script").count(), 0);
    } finally { await app.close(); }
  }
});

test("SSE 后端异常保留已有输出，停止等待且不自动重发", async () => {
  const app = await open({ streamChunks: true });
  try {
    await readyAgent(app.page);
    await app.page.getByLabel("AI 对话输入").fill("SSE错误");
    await app.page.getByRole("button", { name: "发送消息" }).click();
    await app.page.locator(".chat-error").getByText("模拟服务执行失败").waitFor();
    await app.page.locator(".markdown-body").getByText("磁盘正常", { exact: true }).waitFor();
    assert.equal(await app.page.getByRole("button", { name: "停止等待" }).count(), 0);
    assert.equal(app.calls.filter(({ path }) => path === "chat_stream").length, 1);
  } finally { await app.close(); }
});

test("左侧目录复用 SSH 连接的独立 SFTP：自动读取、导航、筛选和路径输入", async () => {
  const app = await open({ managed: true, terminal: true });
  const { page, calls } = app;
  try {
    await connectProfile(page);
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await page.getByRole("tab", { name: "文件目录", exact: true }).click();
    await page.locator("#left-sidebar .file-list").getByText("部署记录.txt", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("远程目录路径").inputValue(), "/root");
    assert.equal(await page.locator("#right-sidebar .files-pane").count(), 0);
    assert.equal(calls.filter(({ path }) => path === "open").length, 1);
    const first = calls.find(({ path }) => path === "files");
    assert.equal(first.connectionId, "host-a");
    assert.equal(first.remotePath, ".");
    assert.equal(first.body, null);
    await page.getByRole("button", { name: "projects", exact: true }).click();
    await page.locator(".file-list").getByText("README.md", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("远程目录路径").inputValue(), "/root/projects");
    await page.getByRole("button", { name: "上一级", exact: true }).click();
    await page.locator(".file-list").getByText("部署记录.txt", { exact: true }).waitFor();
    await page.getByLabel("筛选文件").fill("部署");
    assert.equal(await page.locator(".file-row").count(), 1);
    await page.getByLabel("远程目录路径").fill("/var/log");
    await page.getByLabel("远程目录路径").press("Enter");
    await page.waitForFunction(() => document.querySelector('[aria-label="远程目录路径"]').value === "/var/log"
      && !document.querySelector('[aria-label="刷新目录"]').disabled);
    assert.equal(calls.filter(({ path }) => path === "files").at(-1).remotePath, "/var/log");
    assert.equal(calls.filter(({ path }) => path === "write" || path === "exec").length, 0);
  } finally { await app.close(); }
});

test("文件目录跟随操作中的 A，不被候选 B 或关闭后的旧请求覆盖", async () => {
  const app = await open({ managed: true, terminal: true, directoryDelay: 350 });
  const { page, calls } = app;
  try {
    await connectProfile(page);
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await page.locator(".profile-row").getByText("测试终端 B", { exact: true }).click();
    await page.getByRole("tab", { name: "文件目录", exact: true }).click();
    await page.locator(".files-target").getByText("测试终端 A", { exact: true }).waitFor();
    await waitForCall(calls, ({ path }) => path === "files");
    await closeProfile(page);
    await connectProfile(page);
    await page.getByRole("tab", { name: "文件目录", exact: true }).click();
    await page.locator(".files-target").getByText("测试终端 B", { exact: true }).waitFor();
    await page.locator(".file-list").getByText("部署记录.txt", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("远程目录路径").inputValue(), "/srv");
    await delay(500);
    assert.equal(await page.getByLabel("远程目录路径").inputValue(), "/srv");
    assert.deepEqual(calls.filter(({ path }) => path === "open").map(({ body }) => body.connectionId), ["host-a", "host-b"]);
  } finally { await app.close(); }
});

test("独立 SFTP 读取与 AI、手动终端输入互不阻塞", async () => {
  const app = await open({ managed: true, terminal: true, streamChunks: true, directoryDelay: 500 });
  const { page, calls } = app;
  try {
    await connectProfile(page);
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await readyAgent(page);
    await page.getByLabel("AI 对话输入").fill("只停止等待");
    await page.getByRole("button", { name: "发送消息" }).click();
    await page.locator(".message-assistant .message-text").getByText("第一段", { exact: true }).waitFor();
    await page.getByRole("tab", { name: "文件目录", exact: true }).click();
    await waitForCall(calls, ({ path }) => path === "files");
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type("pwd");
    await waitForCall(calls, ({ path }) => path === "write");
    assert.equal(await page.locator(".terminal-operation").count(), 0);
    await page.getByRole("button", { name: "停止等待" }).click();
    await page.getByRole("alert").getByText("已停止等待。", { exact: true }).waitFor();
    await page.locator(".file-list").getByText("部署记录.txt", { exact: true }).waitFor();
    await page.getByRole("button", { name: "刷新目录", exact: true }).click();
    await page.getByLabel("AI 对话输入").fill("目录读取时也能发送");
    assert.equal(await page.getByRole("button", { name: "发送消息" }).isEnabled(), true);
    await page.getByRole("button", { name: "发送消息" }).click();
    await page.locator(".message-user").getByText("目录读取时也能发送", { exact: true }).waitFor();
    assert.equal(calls.filter(({ path }) => path === "exec").length, 0);
  } finally { await app.close(); }
});

test("SFTP 目录仅保留必要字段，特殊文件名按原文保留并拒绝坏数据", async () => {
  const app = await open();
  try {
    const result = await app.page.evaluate(async () => {
      const { parseRemoteDirectory } = await import("/src/remoteDirectory.ts");
      const valid = { path: "/目录", parent: "/", entries: [
        { name: "项目 A", kind: "directory", size: null, password: "never-store" },
        { name: "第一行\n第二行.txt", kind: "file", size: 12 }, { name: "a b's.txt", kind: "file", size: 20 },
      ], truncated: false, privateKey: "never-store" };
      const rejected = [];
      for (const data of [null, {}, { ...valid, path: "relative" }, { ...valid, entries: [{ name: "../bad", kind: "file", size: 1 }] },
        { ...valid, entries: [{ name: "bad\0name", kind: "file", size: 1 }] }, { ...valid, entries: Array(1001).fill(valid.entries[0]) },
        { ...valid, entries: [{ name: "a", kind: "file", size: -1 }] }]) {
        try { parseRemoteDirectory(data); rejected.push(false); } catch { rejected.push(true); }
      }
      return { directory: parseRemoteDirectory(valid), rejected };
    });
    assert.equal(result.directory.path, "/目录");
    assert.equal(result.directory.parent, "/");
    assert.deepEqual(result.directory.entries.map(({ name }) => name).sort(), ["项目 A", "第一行\n第二行.txt", "a b's.txt"].sort());
    assert.equal(result.rejected.every(Boolean), true);
    assert.equal(JSON.stringify(result.directory).includes("never-store"), false);
  } finally { await app.close(); }
});

test("简化入口和桌面、窄屏布局截图：文件在左侧，AI 始终在右侧", async () => {
  const app = await open({ managed: true, terminal: true, streamChunks: true });
  const { page } = app;
  try {
    await mkdir("test-results", { recursive: true });
    assert.equal(await page.getByRole("button", { name: "添加服务器", exact: true }).count(), 1);
    assert.equal(await page.locator(".profile-connect").count(), 2);
    assert.equal(await page.locator("#terminal-panel .heading-tools button").count(), 1);
    assert.equal(await page.locator("#activity-bar").count(), 1);
    assert.equal(await page.getByRole("button", { name: "服务设置", exact: true }).count(), 1);
    await connectProfile(page);
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await readyAgent(page);
    await page.getByLabel("AI 对话输入").fill("SSE正常");
    await page.getByRole("button", { name: "发送消息" }).click();
    await page.locator(".markdown-body h2").getByText("服务器状态").waitFor();
    await page.locator(".chat-wait").waitFor({ state: "hidden" });
    await page.locator(".tool-item").filter({ hasText: "executeCommand" }).locator("summary").click();
    await page.screenshot({ path: "test-results/workbench-dark.png" });
    await page.getByRole("tab", { name: "文件目录", exact: true }).click();
    await page.locator("#left-sidebar .file-list").getByText("部署记录.txt", { exact: true }).waitFor();
    await page.screenshot({ path: "test-results/workbench-files.png" });
    await page.getByRole("button", { name: "切换主题" }).click();
    await page.screenshot({ path: "test-results/workbench-light.png" });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.getByRole("tab", { name: "文件目录", exact: true }).click();
      await page.locator("#left-sidebar .file-list").getByText("部署记录.txt", { exact: true }).waitFor();
      await page.screenshot({ path: `test-results/files-${width}.png` });
      await page.getByRole("button", { name: "AI 助手显示切换", exact: true }).click();
      await page.getByLabel("AI 对话输入").waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const bounds = await page.getByLabel("AI 对话输入").boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
      await page.screenshot({ path: `test-results/chat-${width}.png` });
    }
    // 当前 xterm 使用 DOM renderer；恢复终端后验证真实文字及布局，不要求不存在的 Canvas。
    await page.getByRole("button", { name: "终端显示切换", exact: true }).click();
    const prompt = page.locator(".xterm-rows").getByText("ready$");
    await prompt.waitFor({ state: "visible" });
    const screenBounds = await page.locator(".xterm-screen").boundingBox();
    assert.ok(screenBounds && screenBounds.width > 0 && screenBounds.height > 0);
  } finally { await app.close(); }
});

test("黑蓝绿黄红分工明确，深浅主题的状态文字和主按钮保持可读", async () => {
  const app = await open({ managed: true, terminal: true, streamChunks: true });
  const { page } = app;
  const contrast = (first, second) => {
    const luminance = (hex) => {
      const rgb = hex.slice(1).match(/../g).map((part) => parseInt(part, 16) / 255)
        .map((channel) => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
      return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
    };
    const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
    return (values[0] + .05) / (values[1] + .05);
  };
  try {
    await connectProfile(page);
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await page.getByRole("tab", { name: "文件目录", exact: true }).click();
    await page.locator(".file-list").getByText("部署记录.txt", { exact: true }).waitFor();
    await readyAgent(page);
    await page.getByLabel("AI 对话输入").fill("SSE工具失败");
    await page.getByRole("button", { name: "发送消息" }).click();
    await page.locator(".chat-wait").waitFor({ state: "hidden" });
    await page.locator(".tool-item[data-status='error']").waitFor();
    await page.locator(".files-feedback[role='status']").waitFor({ state: "hidden" });
    await page.getByLabel("AI 对话输入").fill("继续检查");
    await page.mouse.move(700, 10);
    const colors = await page.evaluate(() => ({
      black: getComputedStyle(document.querySelector(".xterm-viewport")).backgroundColor,
      blue: getComputedStyle(document.querySelector(".activity-bar [aria-selected='true']"), "::before").backgroundColor,
      primary: getComputedStyle(document.querySelector(".send-button")).backgroundColor,
      green: getComputedStyle(document.querySelector(".tool-item[data-status='success'] summary > span")).color,
      yellow: getComputedStyle(document.querySelector("button.file-name svg")).color,
      red: getComputedStyle(document.querySelector(".tool-item[data-status='error'] summary > span")).color,
    }));
    assert.deepEqual(colors, { black: "rgb(11, 12, 14)", blue: "rgb(112, 176, 255)", primary: "rgb(37, 99, 235)",
      green: "rgb(98, 219, 149)", yellow: "rgb(244, 208, 111)", red: "rgb(255, 129, 138)" });
    await mkdir("test-results", { recursive: true });
    await page.screenshot({ path: "test-results/palette-black-blue-green-yellow-red.png" });
    for (const theme of ["dark", "light"]) {
      if (theme === "light") await page.getByRole("button", { name: "切换主题" }).click();
      const tokens = await page.evaluate(() => {
        const style = getComputedStyle(document.querySelector(".workspace"));
        return Object.fromEntries(["text", "muted", "blue", "accent", "warning", "danger", "surface", "panel",
          "on-solid", "blue-solid", "blue-solid-hover", "danger-fill", "danger-hover", "warning-soft", "warning-line"]
          .map((name) => [name, style.getPropertyValue("--" + name).trim()]));
      });
      for (const name of ["text", "muted", "blue", "accent", "warning", "danger"]) {
        for (const background of ["surface", "panel"]) {
          assert.ok(contrast(tokens[name], tokens[background]) >= 4.5, `${theme}: ${name} on ${background}`);
        }
      }
      for (const name of ["blue-solid", "blue-solid-hover", "danger-fill", "danger-hover"]) {
        assert.ok(contrast(tokens["on-solid"], tokens[name]) >= 4.5, `${theme}: button ${name}`);
      }
      for (const name of ["warning-soft", "warning-line"]) {
        assert.ok(contrast(tokens.warning, tokens[name]) >= 4.5, `${theme}: warning on ${name}`);
      }
    }
    await page.getByLabel("AI 对话输入").fill("只停止等待");
    await page.getByRole("button", { name: "发送消息" }).click();
    await page.locator(".message-assistant .message-text").getByText("第一段", { exact: true }).waitFor();
    assert.equal(await page.locator(".chat-wait > svg").evaluate((icon) => getComputedStyle(icon).color), "rgb(135, 99, 12)");
    await page.getByRole("button", { name: "停止等待" }).click();
    await page.getByRole("alert").getByText("已停止等待。", { exact: true }).waitFor();
  } finally { await app.close(); }
});

test("服务器行常驻连接、编辑、删除；非选中服务器直连且快速双击不重复创建", async () => {
  const app = await open({ managed: true, terminal: true, openDelay: 450 });
  const { page, calls } = app;
  try {
    await page.locator(".profile-row").getByText("测试终端 A", { exact: true }).waitFor();
    for (const row of await page.locator(".profile-row").all()) {
      assert.equal(await row.locator(".profile-tools > button").count(), 3);
      assert.equal(await row.locator(".profile-menu").count(), 0);
    }
    assert.equal(await page.locator("#terminal-panel").getByRole("button", { name: /连接|断开|关闭终端/ }).count(), 0);
    const button = page.getByRole("button", { name: "连接 测试终端 B", exact: true });
    // 同一事件循环内重复触发，验证同步门闩而不只验证异步 disabled 样式。
    await button.evaluate((element) => { element.click(); element.click(); });
    await waitForCall(calls, ({ path }) => path === "open");
    assert.equal(await page.getByRole("button", { name: "连接 测试终端 A", exact: true }).isDisabled(), true);
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    assert.equal(await page.locator(".terminal-tab-label").textContent(), "测试终端 B");
    assert.deepEqual(calls.filter(({ path }) => path === "open").map(({ body }) => body.connectionId), ["host-b"]);
    assert.deepEqual(calls.filter(({ path }) => path === "connect").map(({ connectionId }) => connectionId), ["host-b"]);
    await page.getByLabel("AI 对话输入").fill("检查状态");
    await page.getByRole("button", { name: "发送消息" }).click();
    await page.locator(".message-assistant").waitFor();
    assert.equal(calls.find(({ path }) => path === "chat_stream").body.terminalSessionId, "pty-b");
    const active = page.locator('.profile-row[data-active="true"]');
    assert.equal(await active.locator(".profile-tools > button").count(), 3);
    assert.equal(await active.getByRole("button", { name: "断开 测试终端 B", exact: true }).isVisible(), true);
    assert.equal(await active.locator(".profile-menu").count(), 0);
    await mkdir("test-results", { recursive: true });
    await page.screenshot({ path: "test-results/server-row-actions.png" });
    await page.getByRole("separator", { name: "调整左侧栏宽度" }).press("Home");
    for (const row of await page.locator(".profile-row").all()) {
      const card = await row.boundingBox();
      assert.equal(await row.locator(".profile-text strong").evaluate((name) => name.scrollWidth <= name.clientWidth), true);
      for (const control of await row.locator(".profile-tools > button, .profile-tools summary").all()) {
        const bounds = await control.boundingBox();
        assert.ok(bounds.x >= card.x && bounds.x + bounds.width <= card.x + card.width);
      }
    }
    await page.screenshot({ path: "test-results/server-row-actions-narrow.png" });
    await page.setViewportSize({ width: 320, height: 844 });
    await showServers(page);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: "test-results/server-row-actions-mobile.png" });
  } finally { await app.close(); }
});

test("从 A 行连接切换到 B：先关闭旧 Shell，再建立 B，并更新目录和 AI 会话", async () => {
  const app = await open({ managed: true, terminal: true });
  const { page, calls } = app;
  try {
    await connectProfile(page, "测试终端 A");
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await connectProfile(page, "测试终端 B");
    await page.getByText("已连接终端 · 测试终端 B", { exact: true }).waitFor();
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    assert.deepEqual(calls.filter(({ path }) => ["connect", "open", "close"].includes(path)).map((call) =>
      [call.path, call.connectionId ?? call.body?.connectionId ?? call.sessionId]),
    [["connect", "host-a"], ["open", "host-a"], ["close", "pty-a"], ["connect", "host-b"], ["open", "host-b"]]);
    await page.getByRole("tab", { name: "文件目录", exact: true }).click();
    await page.locator(".file-list").getByText("部署记录.txt", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("远程目录路径").inputValue(), "/srv");
    assert.equal(calls.find(({ path }) => path === "files").connectionId, "host-b");
    await page.getByLabel("AI 对话输入").fill("检查 B");
    await page.getByRole("button", { name: "发送消息" }).click();
    await page.locator(".message-assistant").waitFor();
    assert.equal(calls.find(({ path }) => path === "chat_stream").body.terminalSessionId, "pty-b");
  } finally { await app.close(); }
});

test("旧 Shell 关闭未确认，不继续连接或打开目标服务器", async () => {
  const app = await open({ managed: true, terminal: true, failClose: true });
  const { page, calls } = app;
  try {
    await connectProfile(page, "测试终端 A");
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await connectProfile(page, "测试终端 B");
    await page.locator(".terminal-error").getByText(/未能确认服务端终端已关闭/).waitFor();
    await delay(200);
    assert.deepEqual(calls.filter(({ path }) => path === "open").map(({ body }) => body.connectionId), ["host-a"]);
    assert.deepEqual(calls.filter(({ path }) => path === "connect").map(({ connectionId }) => connectionId), ["host-a"]);
    assert.equal(await page.getByText("已连接终端 · 测试终端 B", { exact: true }).count(), 0);
  } finally { await app.close(); }
});

test("竖向功能栏独立保留，切换与键盘导航保留侧栏内容且不重连终端", async () => {
  const app = await open({ managed: true, terminal: true });
  const { page, calls } = app;
  try {
    const rail = page.getByRole("tablist", { name: "功能导航", exact: true });
    assert.equal(await rail.getAttribute("aria-orientation"), "vertical");
    assert.equal(await page.locator("#left-sidebar [role='tablist']").count(), 0);
    assert.deepEqual(await rail.getByRole("tab").evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute("aria-label"))), ["服务器", "文件目录", "流程图"]);
    const servers = rail.getByRole("tab", { name: "服务器", exact: true });
    const files = rail.getByRole("tab", { name: "文件目录", exact: true });
    const first = await servers.boundingBox();
    const second = await files.boundingBox();
    assert.equal(first.x, second.x);
    assert.ok(second.y >= first.y + first.height);
    assert.equal((await rail.boundingBox()).width, 44);
    await connectProfile(page, "测试终端 A");
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await page.getByLabel("搜索服务器").fill("测试终端 A");
    await files.click();
    await page.locator("#left-sidebar .file-list").getByText("部署记录.txt", { exact: true }).waitFor();
    await page.getByRole("button", { name: "左侧栏显示切换", exact: true }).click();
    await page.locator("#left-sidebar").waitFor({ state: "hidden" });
    assert.equal(await rail.isVisible(), true);
    assert.equal(await files.getAttribute("aria-selected"), "false");
    await files.click();
    await page.locator("#left-sidebar").waitFor({ state: "visible" });
    assert.equal(await page.getByLabel("远程目录路径").inputValue(), "/root");
    await files.press("ArrowUp");
    await page.locator(".sidebar-heading").getByRole("heading", { name: "SSH 服务器", exact: true }).waitFor();
    assert.equal(await page.getByLabel("搜索服务器").inputValue(), "测试终端 A");
    await servers.press("End");
    await page.locator("#diagram-content").waitFor({ state: "visible" });
    assert.equal(await rail.getByRole("tab", { name: "流程图", exact: true }).getAttribute("aria-selected"), "true");
    await rail.getByRole("tab", { name: "流程图", exact: true }).press("Home");
    await page.locator(".sidebar-heading").getByRole("heading", { name: "SSH 服务器", exact: true }).waitFor();
    assert.equal(calls.filter(({ path }) => path === "connect").length, 1);
    assert.equal(calls.filter(({ path }) => path === "open").length, 1);
    assert.equal(calls.filter(({ path }) => path === "close").length, 0);
    await mkdir("test-results", { recursive: true });
    await page.screenshot({ path: "test-results/activity-bar-desktop.png" });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await files.click();
      await page.locator(".file-list").getByText("部署记录.txt", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const railBounds = await rail.boundingBox();
      const sidebarBounds = await page.locator("#left-sidebar").boundingBox();
      assert.equal(railBounds.width, 44);
      assert.ok(sidebarBounds.x >= railBounds.x + railBounds.width);
      await page.screenshot({ path: `test-results/activity-bar-${width}.png` });
      await servers.click();
      await page.getByLabel("搜索服务器").waitFor();
      await page.getByRole("button", { name: "AI 助手显示切换", exact: true }).click();
      const input = await page.getByLabel("AI 对话输入").boundingBox();
      assert.ok(input.x >= 44 && input.x + input.width <= width);
      assert.equal(await rail.isVisible(), true);
    }
  } finally { await app.close(); }
});

test("断开非当前服务器只断开该行 SSH，不关闭另一台终端或改写 AI 绑定", async () => {
  const app = await open({ managed: true, terminal: true });
  const { page, calls } = app;
  try {
    await connectProfile(page, "测试终端 A");
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await connectProfile(page, "测试终端 B");
    await page.getByText("已连接终端 · 测试终端 B", { exact: true }).waitFor();
    const closes = calls.filter(({ path }) => path === "close").length;
    await page.getByRole("button", { name: "断开 测试终端 A", exact: true }).click();
    await page.getByRole("button", { name: "连接 测试终端 A", exact: true }).waitFor();
    assert.equal(calls.filter(({ path }) => path === "close").length, closes);
    assert.deepEqual(calls.filter(({ path }) => path === "disconnect").map(({ connectionId }) => connectionId), ["host-a"]);
    assert.equal(await page.locator(".terminal-tab-label").textContent(), "测试终端 B");
    await readyAgent(page);
    await page.getByLabel("AI 对话输入").fill("检查 B");
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    await page.locator(".message-assistant").waitFor();
    assert.equal(calls.find(({ path }) => path === "chat_stream").body.terminalSessionId, "pty-b");
    assert.equal(await page.locator(".profile-menu").count(), 0);
  } finally { await app.close(); }
});

test("刷新后没有本地 Shell 的已连接服务器，原按钮仍直接断开 SSH", async () => {
  const app = await open({ managed: true, terminal: true });
  const { page, calls } = app;
  try {
    await connectProfile(page, "测试终端 A");
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await page.reload();
    await page.getByRole("button", { name: "断开 测试终端 A", exact: true }).click();
    await page.getByRole("button", { name: "连接 测试终端 A", exact: true }).waitFor();
    assert.equal(calls.filter(({ path }) => path === "open").length, 1);
    assert.deepEqual(calls.filter(({ path }) => path === "disconnect").map(({ connectionId }) => connectionId), ["host-a"]);
    await connectProfile(page, "测试终端 A");
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    assert.equal(calls.filter(({ path }) => path === "open").length, 2);
  } finally { await app.close(); }
});

test("SSH 断开失败保留已连接状态和具体错误，重试不重复创建或关闭 Shell", async () => {
  const app = await open({ managed: true, terminal: true, failDisconnect: true });
  const { page, calls } = app;
  try {
    await connectProfile(page, "测试终端 A");
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await page.getByRole("button", { name: "断开 测试终端 A", exact: true }).click();
    await page.getByRole("alert").getByText("服务端未确认断开。", { exact: true }).waitFor();
    const control = page.getByRole("button", { name: "断开 测试终端 A", exact: true });
    assert.equal(await control.isEnabled(), true);
    assert.equal(calls.filter(({ path }) => path === "disconnect").length, 1);
    await control.click();
    await page.getByRole("button", { name: "连接 测试终端 A", exact: true }).waitFor();
    assert.equal(calls.filter(({ path }) => path === "close").length, 1);
    assert.equal(calls.filter(({ path }) => path === "disconnect").length, 2);
    assert.equal(calls.filter(({ path }) => path === "open").length, 1);
  } finally { await app.close(); }
});

test("AI 列表被 HTML 回退时显示原因；手动刷新保留草稿，恢复后才能发送", async () => {
  const app = await open({ failAgentOnce: true });
  const { page, calls } = app;
  try {
    await page.getByRole("alert").getByText(/智能体列表加载失败：服务没有返回有效的 JSON/).waitFor();
    const input = page.getByLabel("AI 对话输入");
    await input.fill("保留草稿");
    assert.equal(await page.getByRole("button", { name: "发送消息", exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "发送消息", exact: true }).getAttribute("title"), "智能体列表加载失败");
    assert.equal(calls.filter(({ path }) => path === "chat_stream" || path === "create_session").length, 0);
    await page.getByRole("button", { name: "刷新智能体", exact: true }).click();
    await readyAgent(page);
    assert.equal(await input.inputValue(), "保留草稿");
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    await page.locator(".message-assistant").waitFor();
    assert.equal(calls.filter(({ path }) => path === "chat_stream").length, 1);
    assert.equal(calls.find(({ path }) => path === "chat_stream").body.message, "保留草稿");
    assert.equal(await page.locator(".chat-service-error").count(), 0);
  } finally { await app.close(); }
});

test("首次 AI 查询失败后，SSH 连通会重新读取列表，但不会自动发聊天或执行命令", async () => {
  const app = await open({ managed: true, terminal: true, failAgentOnce: true });
  const { page, calls } = app;
  try {
    await page.getByRole("alert").getByText(/智能体列表加载失败/).waitFor();
    await connectProfile(page, "测试终端 A");
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await readyAgent(page);
    assert.equal(await page.locator(".chat-service-error").count(), 0);
    assert.equal(calls.filter(({ path }) => path === "query_ai_agent_config_list").length, 2);
    assert.equal(calls.filter(({ path }) => path === "chat_stream" || path === "write" || path === "exec").length, 0);
    await page.getByLabel("AI 对话输入").fill("检查服务器状态");
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    await page.locator(".message-assistant").waitFor();
    assert.equal(calls.find(({ path }) => path === "chat_stream").body.terminalSessionId, "pty-a");
  } finally { await app.close(); }
});

test("AI 列表为空时不伪造 Agent ID，发送禁用并显示配置问题", async () => {
  const app = await open({ emptyAgents: true });
  const { page, calls } = app;
  try {
    await page.getByRole("alert").getByText("后端没有返回可用智能体，请检查智能体配置。", { exact: true }).waitFor();
    await page.getByLabel("AI 对话输入").fill("不能发给不存在的智能体");
    assert.equal(await page.getByRole("button", { name: "发送消息", exact: true }).isDisabled(), true);
    assert.equal(calls.filter(({ path }) => path === "chat_stream" || path === "create_session").length, 0);
  } finally { await app.close(); }
});

test("工具调用保留文字说明、问题和结果，不显示 JSON 参数或重复命令", async () => {
  const app = await open({ streamChunks: true });
  const { page, calls } = app;
  try {
    await readyAgent(page);
    await page.getByLabel("AI 对话输入").fill("SSE参数隐藏");
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    await page.locator(".markdown-body").getByText("服务器未安装 Docker。", { exact: true }).waitFor();
    await page.locator(".chat-wait").waitFor({ state: "hidden" });
    const tools = page.locator(".tool-item");
    assert.equal(await tools.count(), 2);
    for (const tool of await tools.all()) await tool.locator("summary").click();
    await page.locator(".tool-description").getByText("检查服务器是否安装了 Docker，并说明检查结果。", { exact: true }).waitFor();
    await page.locator(".tool-detail pre").getByText("检查完成，当前未安装 Docker。", { exact: true }).waitFor();
    await page.locator(".tool-detail pre").filter({ hasText: "未找到 Docker。" }).waitFor();
    assert.match(await page.locator(".markdown-body").textContent(), /我先检查容器运行环境，再整理检查结果。/);
    assert.equal(await page.locator(".message-user").getByText("SSE参数隐藏", { exact: true }).count(), 1);
    const trace = await page.locator(".tool-trace").textContent();
    assert.match(trace, /请确认是否需要安装。/);
    assert.doesNotMatch(trace, /hidden-|"request"|"command"|"output"|"success"|参数/);
    assert.doesNotMatch(await page.locator(".tool-trace").innerHTML(), /hidden-/);
    assert.equal(await page.locator(".tool-item[data-status='error']").count(), 1);
    assert.equal(calls.filter(({ path }) => path === "write" || path === "exec").length, 0);
    await mkdir("test-results", { recursive: true });
    await page.screenshot({ path: "test-results/chat-readable-tools.png" });
    await page.setViewportSize({ width: 320, height: 844 });
    await page.getByRole("button", { name: "AI 助手显示切换", exact: true }).click();
    await page.getByLabel("AI 对话输入").waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.locator(".tool-description").evaluate((item) => item.scrollWidth <= item.clientWidth), true);
    await page.screenshot({ path: "test-results/chat-readable-tools-320.png" });
  } finally { await app.close(); }
});

test("无法解析、数组及未知嵌套工具参数不回退为原始 JSON，正常回复不受影响", async () => {
  const app = await open({ streamChunks: true });
  const { page } = app;
  try {
    await readyAgent(page);
    await page.getByLabel("AI 对话输入").fill("SSE参数边界");
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    await page.locator(".markdown-body").getByText("服务器未安装 Docker。", { exact: true }).waitFor();
    await page.locator(".chat-wait").waitFor({ state: "hidden" });
    for (const tool of await page.locator(".tool-item").all()) await tool.locator("summary").click();
    assert.doesNotMatch(await page.locator(".tool-trace").innerHTML(), /hidden-/);
    assert.equal(await page.locator(".tool-description, .tool-detail").count(), 0);
    assert.equal(await page.locator(".tool-item[data-status='error']").count(), 1);
    assert.match(await page.locator(".markdown-body").textContent(), /我先检查容器运行环境/);
  } finally { await app.close(); }
});

test("目录意图预取去重，进入子目录与返回上级命中缓存，刷新强制重新读取", async () => {
  const app = await open({ managed: true, terminal: true, directoryDelay: 400 });
  const { page, calls } = app;
  try {
    await connectProfile(page, "测试终端 A");
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await page.getByRole("tab", { name: "文件目录", exact: true }).click();
    await page.locator(".file-list").getByText("部署记录.txt", { exact: true }).waitFor();
    const folder = page.getByRole("button", { name: "projects", exact: true });
    await folder.hover();
    await waitForCall(calls, ({ path, remotePath }) => path === "files" && remotePath === "/root/projects");
    await delay(500);
    await folder.click();
    await page.locator(".file-list").getByText("README.md", { exact: true }).waitFor({ timeout: 250 });
    assert.equal(calls.filter(({ path, remotePath }) => path === "files" && remotePath === "/root/projects").length, 1);
    await page.getByRole("button", { name: "上一级", exact: true }).click();
    await page.locator(".file-list").getByText("部署记录.txt", { exact: true }).waitFor({ timeout: 250 });
    assert.equal(calls.filter(({ path }) => path === "files").length, 2);
    await page.getByRole("button", { name: "刷新目录", exact: true }).click();
    await page.locator(".files-feedback[role='status']").waitFor({ state: "hidden" });
    assert.equal(calls.filter(({ path }) => path === "files").length, 3);
    assert.equal(calls.filter(({ path }) => path === "files").at(-1).remotePath, "/root");
    assert.equal(calls.filter(({ path }) => path === "exec" || path === "write").length, 0);
    assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes("README.md")), false);
  } finally { await app.close(); }
});

test("目录读取失败保留原目录，路径特殊字符不作为命令执行，主目录入口不冒充 Shell cwd", async () => {
  const app = await open({ managed: true, terminal: true });
  const { page, calls } = app;
  try {
    await connectProfile(page, "测试终端 A");
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await page.getByRole("tab", { name: "文件目录", exact: true }).click();
    await page.locator(".file-list").getByText("部署记录.txt", { exact: true }).waitFor();
    const path = page.getByLabel("远程目录路径");
    await path.fill("/denied");
    await path.press("Enter");
    await page.getByRole("alert").getByText("没有权限读取该目录。", { exact: true }).waitFor();
    assert.equal(await page.locator(".file-list").getByText("部署记录.txt", { exact: true }).isVisible(), true);
    const literal = "/目录/a b's[*]?\\name; echo test ";
    await path.fill(literal);
    await path.press("Enter");
    await page.locator(".files-feedback[role='status']").waitFor({ state: "hidden" });
    assert.equal(calls.filter(({ path }) => path === "files").at(-1).remotePath, literal);
    assert.equal(calls.filter(({ path }) => path === "exec" || path === "write").length, 0);
    assert.equal(await page.getByRole("button", { name: "定位终端目录", exact: true }).count(), 0);
    await page.getByRole("button", { name: "用户主目录", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="远程目录路径"]').value === "/root");
  } finally { await app.close(); }
});

test("目录缓存有上限和过期时间，刷新、失败、失效中的请求不会污染新一代缓存", async () => {
  const app = await open();
  try {
    const result = await app.page.evaluate(async () => {
      const { DirectoryCache } = await import("/src/remoteDirectory.ts");
      const originalNow = Date.now;
      let now = 1000;
      Date.now = () => now;
      try {
        let reads = 0;
        const directory = (path) => ({ path, parent: "/", entries: [], truncated: false });
        const cache = new DirectoryCache(async (path) => { reads++; return { ...directory(path === "." ? "/root" : path),
          entries: [{ name: "version-" + reads, kind: "file", size: 0 }] }; }, 100);
        await cache.load(".");
        await cache.load("/root");
        const cached = reads;
        now += 101;
        await cache.load("/root");
        const expired = reads;
        await cache.load("/root", true);
        const forced = reads;
        const homeVersion = (await cache.load(".")).entries[0].name;
        cache.clear();
        await cache.load("/root");
        const invalidated = reads;
        for (let index = 0; index < 45; index++) await cache.load("/dir-" + index);
        const beforeEvicted = reads;
        await cache.load("/root");
        const evicted = reads === beforeEvicted + 1;
        let attempts = 0;
        const errors = new DirectoryCache(async () => { if (++attempts === 1) throw new Error("failure"); return directory("/ok"); });
        await errors.load("/ok").catch(() => {});
        await errors.load("/ok");
        const resolvers = [];
        let flights = 0;
        const pending = new DirectoryCache(() => { flights++; return new Promise((resolve) => resolvers.push(resolve)); });
        const first = pending.load("/a");
        const duplicate = pending.load("/a");
        const deduped = first === duplicate && flights === 1;
        pending.clear();
        const second = pending.load("/a");
        resolvers[0](directory("/old"));
        await first;
        resolvers[1](directory("/new"));
        await second;
        const latest = await pending.load("/a");
        return { cached, expired, forced, homeVersion, invalidated, evicted, attempts, deduped, latest: latest.path, flights };
      } finally { Date.now = originalNow; }
    });
    assert.deepEqual(result, { cached: 1, expired: 2, forced: 3, homeVersion: "version-3", invalidated: 4,
      evicted: true, attempts: 2, deduped: true, latest: "/new", flights: 2 });
  } finally { await app.close(); }
});
