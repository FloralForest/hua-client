import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { createServer } from "vite";

let server;
let browser;
let url;

before(async () => {
  server = await createServer({ logLevel: "silent", server: { host: "127.0.0.1", port: 0, hmr: false } });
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
  page.on("pageerror", (error) => errors.push(error.message));
  if (options.legacyAgentUrl) {
    await page.addInitScript((value) => localStorage.setItem("huassh:agent-url:v1", value), options.legacyAgentUrl);
  }
  await context.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const endpoint = new URL(request.url());
    const path = endpoint.pathname.split("/").at(-1);
    const body = request.postDataJSON();
    calls.push({ path, body, origin: endpoint.origin });
    let data;
    if (path === "query_ai_agent_config_list") data = [
      { agentId: "diagram-fixture", agentName: "流程图助手" },
      { agentId: "chat-fixture", agentName: "通用聊天助手", privateConfig: "ignored" },
    ];
    else if (path === "create_session") {
      if (!sessions.has(body.userId)) sessions.set(body.userId, `session-${sessions.size + 1}`);
      data = { sessionId: sessions.get(body.userId) };
    }
    else if (path === "chat") data = { content: "测试回复：命令没有自动执行。" };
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
  return { page, calls, close: async () => { await context.close(); assert.deepEqual(errors, []); } };
}

test("旧默认地址迁移到 HuaSSH 后端，手动配置的其他地址保持不变", async () => {
  for (const [legacyAgentUrl, expected] of [
    ["http://127.0.0.1:8091", "http://127.0.0.1:8092"],
    ["http://127.0.0.1:8200", "http://127.0.0.1:8200"],
  ]) {
    const app = await open({ legacyAgentUrl });
    try {
      await app.page.getByText("服务可用", { exact: true }).waitFor();
      assert.equal(app.calls[0].origin, expected);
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

test("AI 左用户右，普通 Enter 换行，同一会话复用，选择 Agent 后新建", async () => {
  const app = await open();
  try {
    await app.page.getByText("服务可用", { exact: true }).waitFor();
    const input = app.page.getByRole("textbox", { name: "AI 对话输入" });
    await input.fill("第一行");
    await input.press("Enter");
    await input.press("Control+Enter");
    await app.page.locator(".message-assistant").getByText("测试回复：命令没有自动执行。").waitFor();
    assert.equal(app.calls.filter((x) => x.path === "chat")[0].body.agentId, "chat-fixture");
    await input.fill("第二条消息");
    await app.page.getByRole("button", { name: "发送消息" }).click();
    await app.page.waitForFunction(() => document.querySelectorAll(".message-assistant").length === 2);
    const sent = app.calls.filter((x) => x.path === "chat").map((x) => x.body);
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
    const switched = app.calls.filter((x) => x.path === "chat").at(-1).body;
    assert.notEqual(switched.userId, sent[0].userId);
    assert.notEqual(switched.sessionId, sent[0].sessionId);
    await app.page.getByRole("button", { name: "新建对话", exact: true }).click();
    assert.equal(await app.page.locator(".message").count(), 0);
    await input.fill("新对话消息");
    await app.page.getByRole("button", { name: "发送消息" }).click();
    await app.page.locator(".message-assistant").getByText("流程图助手").waitFor();
    const fresh = app.calls.filter((x) => x.path === "chat").at(-1).body;
    assert.notEqual(fresh.userId, switched.userId);
    assert.notEqual(fresh.sessionId, switched.sessionId);
  } finally { await app.close(); }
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
