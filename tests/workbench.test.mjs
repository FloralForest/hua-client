import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { createServer } from "vite";

let server;
let browser;
let url;

function installChatFixture(vite) {
  vite.middlewares.use("/api/v1/chat_stream", async (request, response) => {
    const buffers = [];
    for await (const chunk of request) buffers.push(chunk);
    const { message } = JSON.parse(Buffer.concat(buffers).toString());
    response.writeHead(200, { "Content-Type": "application/x-ndjson; charset=UTF-8" });
    response.write(": heartbeat\r\n\r\n");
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
  server = await createServer({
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
});

async function open(options = {}) {
  const context = await browser.newContext({ viewport: options.viewport ?? { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  const calls = [];
  const sessions = new Map();
  const managedProfiles = new Map();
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
    calls.push({ path, body, origin: endpoint.origin, method: request.method(), connectionId, sessionId });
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
      if (options.failConnect && path === "connect") {
        return route.fulfill({ status: 200, headers, json: { code: "0001", info: "服务端无法完成 SSH 认证。" } });
      }
      managedProfiles.get(connectionId).status = path === "connect" ? 1 : 0;
    }
    else if (path === "delete_connection") managedProfiles.delete(connectionId);
    else if (path === "open") {
      assert.equal(managedProfiles.get(body.connectionId).status, 1);
      shellClosed = false;
      reads = 0;
      data = { sessionId: "pty-a", connectionId: body.connectionId, initialOutput: "\x1b[32m连接就绪\x1b[0m\r\n" };
    }
    else if (path === "read") {
      assert.equal(sessionId, "pty-a");
      terminalMetrics.reading++;
      terminalMetrics.maxReading = Math.max(terminalMetrics.maxReading, terminalMetrics.reading);
      const first = ++reads === 1;
      // 故意让读请求比轮询间隔慢，验证不会有并发消费输出的请求。
      await delay(350);
      terminalMetrics.reading--;
      data = { output: shellClosed ? "\r\n远端最后输出\r\n" : first ? "ready$ " : "", closed: shellClosed };
    }
    else if (path === "write") {
      assert.equal(body.sessionId, "pty-a");
      if (options.failWrite) return route.fulfill({ status: 200, headers, json: { code: "0001", info: "写入未确认。" } });
      if (options.closeRemotely && body.input === "\r") shellClosed = true;
    }
    else if (path === "resize") assert.equal(body.sessionId, "pty-a");
    else if (path === "close") assert.equal(sessionId, "pty-a");
    else if (path === "query_ai_agent_config_list") data = [
      { agentId: "diagram-fixture", agentName: "流程图助手" },
      { agentId: "chat-fixture", agentName: "通用聊天助手", privateConfig: "ignored" },
    ];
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
    ["http://127.0.0.1:8091", "http://127.0.0.1:8092"],
    ["http://127.0.0.1:8200", "http://127.0.0.1:8200"],
  ]) {
    const app = await open({ legacyAgentUrl });
    try {
      await app.page.getByText("服务可用", { exact: true }).waitFor();
      assert.equal(app.calls.find((call) => call.path === "query_ai_agent_config_list").origin, expected);
    } finally { await app.close(); }
  }
});

async function addProfile(page, name = "测试服务器") {
  await page.locator(".servers-pane").getByRole("button", { name: "添加服务器", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("名称").fill(name);
  await dialog.getByLabel("主机", { exact: true }).fill("127.0.0.1");
  await dialog.getByLabel("用户名").fill("tester");
  await dialog.getByRole("button", { name: "保存" }).click();
  await page.locator(".profile-row").getByText(name, { exact: true }).waitFor();
}

test("服务器配置支持增改查删，保存后重载，浏览器不会发起 SSH", async () => {
  const app = await open();
  try {
    await addProfile(app.page);
    assert.equal(await app.page.getByRole("button", { name: "连接", exact: true }).isDisabled(), true);
    await app.page.getByRole("button", { name: "编辑 测试服务器" }).click();
    await app.page.getByRole("dialog").getByLabel("名称").fill("更新后的服务器");
    await app.page.getByRole("dialog").getByLabel("端口").fill("2222");
    await app.page.getByRole("dialog").getByRole("button", { name: "保存" }).click();
    await app.page.reload();
    await app.page.locator(".profile-row").getByText("127.0.0.1:2222", { exact: true }).waitFor();
    const storage = await app.page.evaluate(() => JSON.parse(localStorage.getItem("huassh:profiles:v1")));
    assert.deepEqual(Object.keys(storage[0]).sort(), ["host", "id", "name", "port", "username"]);
    await app.page.getByRole("textbox", { name: "搜索服务器" }).fill("不存在");
    await app.page.getByText("未找到匹配的服务器").waitFor();
    await app.page.getByRole("textbox", { name: "搜索服务器" }).fill("");
    await app.page.getByRole("button", { name: "删除 更新后的服务器" }).click();
    await app.page.getByRole("dialog").getByRole("button", { name: "删除", exact: true }).click();
    await app.page.getByText("暂无 SSH 连接").waitFor();
  } finally { await app.close(); }
});

async function fillManaged(page, name) {
  await page.locator(".servers-pane").getByRole("button", { name: "添加服务器", exact: true }).click();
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

    await row.getByRole("button", { name: "编辑 服务端测试" }).click();
    const edit = page.getByRole("dialog");
    await edit.getByRole("button", { name: "高级选项" }).click();
    assert.equal(await edit.getByLabel("连接超时（秒）").inputValue(), "25");
    await edit.getByRole("button", { name: "认证", exact: true }).click();
    assert.equal(await edit.getByLabel("SSH 密码").inputValue(), "");
    await edit.getByRole("button", { name: "保存" }).click();
    await edit.waitFor({ state: "hidden" });
    assert.equal("password" in calls.find((call) => call.path === "update_connection").body, false);

    await row.getByRole("button", { name: "连接服务端 服务端测试" }).click();
    await row.getByText("已连接", { exact: true }).waitFor();
    assert.equal(calls.find((call) => call.path === "connect").connectionId, "managed-1");
    assert.equal(await page.getByRole("button", { name: "打开终端", exact: true }).isEnabled(), true);
    await row.getByRole("button", { name: "断开服务端 服务端测试" }).click();
    await row.getByText("未连接", { exact: true }).waitFor();
    await row.getByRole("button", { name: "删除 服务端测试" }).click();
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
    await page.getByRole("button", { name: "连接并打开" }).click();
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

    await page.getByRole("button", { name: "关闭终端" }).click();
    await page.getByRole("button", { name: "打开终端", exact: true }).waitFor();
    const count = calls.filter(({ path }) => path === "read").length;
    await delay(650);
    assert.equal(calls.filter(({ path }) => path === "read").length, count);
    assert.equal(calls.filter(({ path }) => path === "close").length, 1);
    assert.equal(calls.filter(({ path }) => path === "disconnect" || path === "exec").length, 0);
    await page.locator(".profile-row").getByText("测试终端 A").click();
    await page.getByRole("button", { name: "打开终端", exact: true }).click();
    await rows.getByText("ready$").waitFor();
    assert.equal(calls.filter(({ path }) => path === "connect").length, 1);
    await page.getByRole("button", { name: "关闭终端" }).click();
    await page.getByRole("button", { name: "打开终端", exact: true }).waitFor();
  } finally { await app.close(); }
});

test("AI 对话绑定真实终端，侧栏选择不改去向，关闭后不再携带旧会话", async () => {
  const app = await open({ managed: true, terminal: true });
  const { page, calls } = app;
  try {
    await page.getByRole("button", { name: "连接并打开" }).click();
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
    await page.getByRole("button", { name: "关闭终端" }).click();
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
    await page.getByRole("button", { name: "打开终端", exact: true }).click();
    await rows.getByText("ready$").waitFor();
    await page.locator(".xterm-helper-textarea").press("Enter");
    await rows.getByText("远端最后输出").waitFor();
    await rows.getByText("[终端会话已结束]").waitFor();
    await page.getByRole("button", { name: "打开终端", exact: true }).waitFor();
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
    await page.getByRole("button", { name: "打开终端", exact: true }).click();
    await page.locator(".xterm-rows").getByText("ready$").waitFor();
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type("abc");
    await page.locator(".terminal-error").getByText(/输入已暂停/).waitFor();
    assert.deepEqual(calls.filter(({ path }) => path === "write").map(({ body }) => body.input), ["a"]);
    await page.getByRole("button", { name: "关闭终端" }).click();
    await page.getByRole("button", { name: "打开终端", exact: true }).waitFor();
  } finally { await app.close(); }
});

test("服务端业务报错保留弹窗，连接失败不标记成功，设置能探测 HTTP 服务", async () => {
  const app = await open({ managed: true, failConnect: true, viewport: { width: 390, height: 844 } });
  const { page } = app;
  try {
    await page.getByRole("button", { name: "SSH 服务器", exact: true }).click();
    const form = await fillManaged(page, "后端拒绝");
    await form.getByRole("button", { name: "保存" }).click();
    await form.getByRole("alert").getByText("服务端拒绝测试请求。").waitFor();
    await form.getByRole("button", { name: "基本信息" }).click();
    await form.getByLabel("名称").fill("可保存的连接");
    await form.getByRole("button", { name: "保存" }).click();
    await form.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "连接服务端 可保存的连接" }).click();
    await page.locator(".servers-pane").getByRole("alert").getByText("服务端无法完成 SSH 认证。").waitFor();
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
    await app.page.getByText("服务可用", { exact: true }).waitFor();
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
      assert.equal(await reply.textContent(), "第一段");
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
    await app.page.getByRole("button", { name: "连接", exact: true }).click();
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
    await app.page.getByRole("button", { name: "断开", exact: true }).click();
    await app.page.locator(".footer-session").getByText("SSH 未连接", { exact: true }).waitFor();
  } finally { await app.close(); }
});

test("窄屏能切换三栏，输入区不溢出", async () => {
  const app = await open({ viewport: { width: 390, height: 844 } });
  try {
    await app.page.getByRole("button", { name: "SSH 服务器", exact: true }).click();
    await addProfile(app.page, "移动端测试");
    await app.page.locator(".profile-row").getByText("移动端测试", { exact: true }).click();
    await app.page.locator(".terminal-pane").waitFor();
    await app.page.getByRole("button", { name: "AI 对话", exact: true }).click();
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
    await page.getByRole("button", { name: "活动栏显示切换" }).click();
    assert.ok(!(await page.locator("#activity-bar").isVisible()) && await left.isVisible());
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
    await page.getByRole("button", { name: "连接", exact: true }).click();
    await page.locator(".xterm-rows").getByText("mock-ssh$").waitFor();
    assert.match(await page.locator(".title-connection").getAttribute("title"), /test(er)?@127.0.0.1/);
    const background = () => page.locator(".xterm-viewport").evaluate((element) => getComputedStyle(element).backgroundColor);
    assert.equal(await background(), "rgb(27, 28, 30)");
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
    await page.getByRole("button", { name: "添加 SSH 连接" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("名称").fill("传输测试");
    await dialog.getByLabel("主机", { exact: true }).fill("127.0.0.1");
    await dialog.getByLabel("用户名").fill("tester");
    await dialog.getByRole("button", { name: "保存" }).click();
    await page.getByRole("button", { name: "文件目录", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.sshCalls), []);
    await page.getByRole("button", { name: "打开远程目录" }).click();
    await page.getByRole("button", { name: "projects", exact: true }).click();
    await page.getByText("/home/tester/projects", { exact: true }).waitFor();
    await page.getByRole("button", { name: "上一级", exact: true }).click();
    await page.getByRole("button", { name: "SFTP 传输", exact: true }).click();
    await page.getByRole("button", { name: "下载 报告.txt", exact: true }).click();
    await page.locator(".transfer-history").getByText("报告.txt").waitFor();
    await page.getByRole("button", { name: "上传文件" }).click();
    await page.locator(".transfer-history").getByText("notes.txt").waitFor();
    const calls = await page.evaluate(() => window.sshCalls);
    assert.deepEqual(calls.map(({ name, path }) => [name, path]), [
      ["sftp_list", "."], ["sftp_list", "/home/tester/projects"], ["sftp_list", "/home/tester"],
      ["sftp_download", "/home/tester"], ["sftp_upload", "/home/tester"], ["sftp_list", "/home/tester"],
    ]);
    assert.deepEqual(calls[3].target, { host: "127.0.0.1", port: 22, username: "tester" });
    assert.equal(calls[3].file, "报告.txt");
    assert.ok(app.calls.every(({ path }) => path === "query_ai_agent_config_list"));
  } finally { await app.close(); }
});
