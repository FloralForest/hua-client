/**
 * Formal diagram integration regression. All APIs and draw.io are local protocol fixtures.
 * Uses ephemeral backend/Vite ports and an isolated dependency cache; never starts port 1420.
 * Run: node --test tests/diagram.test.mjs
 */
import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer, resolveConfig } from "vite";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EDITOR_ORIGIN = "https://embed.diagrams.net";
const BASE = "http://127.0.0.1:8092";
const XML = '<mxfile><diagram name="审批"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="task" value="审批" vertex="1" parent="1"><mxGeometry x="80" y="80" width="120" height="60" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>';
const SECOND_XML = XML.replaceAll("审批", "采购");
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect x="20" y="20" width="160" height="60" fill="#59cf99"/><text x="40" y="55">审批流程</text></svg>';
const AGENTS = [
  { agentId: "9007199254740993123", agentName: "另一个智能体" },
  { agentId: "100000", agentName: "SSH AI Agent" },
  { agentId: "100003", agentName: "聊天智能体" },
  { agentId: "100004", agentName: "流程图智能体", agentDesc: "绘制流程图" },
];
const ROUTES = ["/api/v1/ssh", "/api/v1/query_ai_agent_config_list", "/api/v1/create_session", "/api/v1/chat_progress"];
let browser;
let vite;
let backend;
let cacheDir;
let url;
let config;
let currentFixture;

function envelope(data) { return { code: "0000", data }; }
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
async function until(read, description, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(20);
  }
  assert.fail(`Timed out: ${description}`);
}
function json(response, data, status = 200) {
  if (response.destroyed) return;
  response.writeHead(status, { "Content-Type": "application/json; charset=UTF-8" });
  response.end(JSON.stringify(data));
}
async function handleBackend(request, response) {
  const fixture = currentFixture;
  try {
    assert(fixture, "No fixture installed; no request may reach a real backend");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const endpoint = new URL(request.url, BASE);
    const call = { path: endpoint.pathname, method: request.method, headers: request.headers,
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined,
      query: Object.fromEntries(endpoint.searchParams) };
    fixture.calls.push(call);
    if (call.path === "/api/v1/query_ai_agent_config_list") {
      assert.equal(call.method, "GET");
      return json(response, fixture.options.list ? await fixture.options.list(call) : envelope(AGENTS));
    }
    if (call.path === "/api/v1/create_session") {
      assert.equal(call.method, "POST");
      const sessionId = `fixture-session-${++fixture.sessions}`;
      return json(response, fixture.options.session ? await fixture.options.session(call, sessionId) : envelope({ sessionId }));
    }
    if (call.path === "/api/v1/chat_progress") {
      assert.equal(call.method, "POST");
      assert.equal(call.headers.accept, "application/x-ndjson", "Match Spring produces negotiation");
      assert.deepEqual(Object.keys(call.body).sort(), ["agentId", "message", "sessionId", "userId"]);
      assert.equal(call.body.agentId, "100004", "Never fall back to the first/SSH agent");
      assert.match(call.body.userId, /^drawing-[a-f0-9-]{36}$/);
      response.writeHead(200, { "Content-Type": "application/x-ndjson; charset=UTF-8" });
      response.flushHeaders();
      const stream = {
        call,
        send(event, newline = true) { if (!response.destroyed) response.write(JSON.stringify(event) + (newline ? "\n" : "")); },
        end() { if (!response.destroyed) response.end(); },
        async split(event) {
          const raw = Buffer.from(JSON.stringify(event));
          const chinese = raw.indexOf(Buffer.from("审批"));
          const boundary = chinese < 0 ? Math.floor(raw.length / 2) : chinese + 1;
          if (!response.destroyed) response.write(raw.subarray(0, boundary));
          await delay(25);
          if (!response.destroyed) response.write(raw.subarray(boundary));
        },
      };
      fixture.streams.push(stream);
      if (fixture.options.manualProgress) return;
      const result = fixture.options.chat ? await fixture.options.chat(call) : { content: XML };
      stream.send({ kind: "accepted" });
      if (result.error) stream.send({ kind: "error", code: result.error });
      else await stream.split({ kind: "result", content: result.content });
      stream.end();
      return;
    }
    if (call.path === "/api/v1/chat_stream") {
      response.writeHead(200, { "Content-Type": "text/event-stream; charset=UTF-8" });
      response.end(`event: done\ndata: ${JSON.stringify({ event: "done", content: "SSH 会话保持正常" })}\n\n`);
      return;
    }
    if (call.path === "/api/v1/ssh/connection_list") return json(response, envelope(fixture.options.ssh ? [fixture.profile] : []));
    if (call.path === "/api/v1/ssh/get_connection") return json(response, envelope(fixture.profile));
    if (call.path === "/api/v1/ssh/connect") { fixture.profile.status = 1; return json(response, envelope()); }
    if (call.path === "/api/v1/ssh/disconnect") { fixture.profile.status = 0; return json(response, envelope()); }
    if (call.path === "/api/v1/ssh/terminal/open") return json(response, envelope({ sessionId: "fixture-pty-a", connectionId: "fixture-host-a", initialOutput: "SSH fixture ready\r\n" }));
    if (call.path === "/api/v1/ssh/terminal/read") {
      assert.equal(call.query.sessionId, "fixture-pty-a");
      await delay(60);
      return json(response, envelope({ output: ++fixture.reads === 1 ? "ready$ " : "", closed: false }));
    }
    if (["/api/v1/ssh/terminal/write", "/api/v1/ssh/terminal/resize", "/api/v1/ssh/terminal/close"].includes(call.path)) return json(response, envelope());
    if (call.path === "/api/v1/ssh/files") return json(response, envelope({ path: "/root", parent: "/", entries: [], truncated: false }));
    assert.fail(`Unexpected API: ${call.method} ${call.path}`);
  } catch (error) {
    fixture?.failures.push(error.stack ?? String(error));
    if (!response.headersSent) json(response, { code: "fixture_error", info: "Unexpected fixture request" }, 500);
    else response.end();
  }
}

before(async () => {
  backend = createHttpServer((request, response) => { void handleBackend(request, response); });
  await new Promise((done, reject) => backend.listen(0, "127.0.0.1", done).once("error", reject));
  config = await resolveConfig({ root: ROOT, logLevel: "silent" }, "serve");
  const target = `http://127.0.0.1:${backend.address().port}`;
  // Keep the real proxy route table and guards; replacing only the target exposes missing routes.
  const proxy = Object.fromEntries(Object.entries(config.server.proxy ?? {}).map(([path, options]) => [path,
    typeof options === "string" ? { target } : { ...options, target }]));
  cacheDir = await mkdtemp(join(tmpdir(), "huassh-diagram-test-"));
  vite = await createServer({ root: ROOT, cacheDir, logLevel: "silent", server: { host: "127.0.0.1", port: 0, hmr: false, proxy } });
  await vite.listen();
  url = `http://127.0.0.1:${vite.httpServer.address().port}`;
  assert.notEqual(new URL(url).port, "1420");
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
});
after(async () => {
  await browser?.close();
  await vite?.close();
  if (backend) await new Promise((done) => { backend.close(done); backend.closeAllConnections(); });
  // Only the uniquely created temporary Vite cache is removed, never the user's server cache.
  if (cacheDir) {
    assert.equal(dirname(cacheDir).toLowerCase(), resolve(tmpdir()).toLowerCase());
    await rm(cacheDir, { recursive: true, force: true });
  }
});

function root(page) { return page.locator("#diagram-content"); }
function chats(app) { return app.calls.filter((call) => call.path === "/api/v1/chat_progress"); }
function sessions(app) { return app.calls.filter((call) => call.path === "/api/v1/create_session" && call.body.agentId === "100004"); }
async function open(options = {}) {
  const context = await browser.newContext({ viewport: options.viewport ?? { width: 1440, height: 960 }, acceptDownloads: true });
  const fixture = { options, calls: [], failures: [], streams: [], sessions: 0, reads: 0,
    profile: { connectionId: "fixture-host-a", connectionName: "测试终端 A", host: "example.test", port: 22, username: "tester", authType: 1, status: 0 } };
  currentFixture = fixture;
  const errors = [];
  const requests = [];
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => requests.push(request.url()));
  // Block ALL nonlocal traffic. Neither accidental 8091/8092 requests nor a real model can escape.
  await context.route("**/*", async (route) => {
    const address = new URL(route.request().url());
    if (address.origin === url || address.protocol === "data:" || address.protocol === "blob:") return route.continue();
    fixture.failures.push(`Blocked external request: ${address.origin}${address.pathname}`);
    return route.abort();
  });
  await context.route(`${EDITOR_ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html; charset=UTF-8", body: `<!doctype html><html lang="zh"><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;font:14px sans-serif;background:#fafcfe;color:#17202a}header{height:30px;padding:8px;border-bottom:1px solid #bcc7d0}svg{display:block;width:100%;height:calc(100% - 50px)}</style></head><body><header>draw.io 协议替身</header><svg viewBox="0 0 620 340"><path d="M310 90v55m0 70v35" stroke="#516070" fill="none" stroke-width="2"/><rect x="230" y="30" width="160" height="60" rx="4" fill="#cce5ff" stroke="#477bab"/><rect x="230" y="145" width="160" height="70" rx="4" fill="#bcebd5" stroke="#459270"/><rect x="230" y="250" width="160" height="60" rx="4" fill="#ffe7aa" stroke="#b39648"/><text x="310" y="65" text-anchor="middle">开始</text><text x="310" y="185" text-anchor="middle">审批</text><text x="310" y="285" text-anchor="middle">结束</text></svg><script>
    window.loads=[];window.commands=[];window.exports=[];window.ackLoads=${options.editorAck !== false};window.failExports=${options.failExports ?? 0};
    function setDark(dark){window.dark=dark;document.documentElement.style.background=dark?'#131519':'#fafcfe';document.body.style.background=dark?'#131519':'#fafcfe';document.body.style.color=dark?'#e6e8ec':'#17202a'}
    setDark(new URL(location.href).searchParams.get('dark')==='1');
    const parentOrigin=${JSON.stringify(url)};
    function send(value){parent.postMessage(JSON.stringify(value),parentOrigin)}
    addEventListener('message',event=>{
      if(event.origin!==parentOrigin||event.source!==parent||typeof event.data!=='string')return;
      let m;try{m=JSON.parse(event.data)}catch{return}window.commands.push(m);
      if(m.action==='invokeAction'&&['darkMode','lightMode'].includes(m.actionName))setDark(m.actionName==='darkMode');
      if(m.action==='load'){window.loads.push(m.xml);window.currentXml=m.xml;if(typeof m.dark==='boolean')setDark(m.dark);if(window.ackLoads)send({event:'load',xml:m.xml})}
      if(m.action==='export'){
        window.exports.push(m);
        if(window.failExports-->0){send({event:'export',error:'fixture export failed',message:m});return}
        if(m.format==='xml')send({event:'export',data:window.currentXml,xml:window.currentXml,message:m});
        else if(m.format==='xmlsvg')send({event:'export',format:'xmlsvg',data:'data:image/svg+xml;base64,${Buffer.from(SVG).toString("base64")}',message:m});
      }
    });
    setTimeout(()=>send({event:'init'}),${options.editorInitDelay ?? 30});
  </script></body></html>` }));
  await context.route("https://diagram-evil.invalid/**", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Wrong origin fixture</title>" }));
  if (options.initScript) await page.addInitScript(options.initScript);
  return { ...fixture, page, context, errors, requests, async close() {
    await context.close();
    assert.deepEqual(errors, [], "No browser runtime errors");
    assert.deepEqual(fixture.failures, [], "Fixture/API/network contract violations");
  } };
}
async function activate(page) {
  await page.getByRole("tab", { name: "流程图", exact: true }).click();
  await root(page).locator(".diagram-root").waitFor();
  await root(page).locator('.agent-identity[data-agent-id="100004"][data-state="ready"]').waitFor();
  await editor(page);
}
async function ready(page) { await page.goto(url); await activate(page); }
async function send(page, message) {
  await root(page).getByRole("textbox", { name: "输入消息", exact: true }).fill(message);
  await root(page).getByRole("button", { name: "发送消息", exact: true }).click();
}
async function editor(page) {
  await root(page).getByTitle("draw.io 流程图编辑器", { exact: true }).waitFor({ state: "attached" });
  const frame = await until(() => page.frames().find((item) => item.url().startsWith(EDITOR_ORIGIN) && item.name() !== "rogue-diagram"), "editor iframe");
  await frame.waitForFunction(() => typeof window.currentXml === "string");
  return frame;
}
async function editorEvent(page, event) {
  await (await editor(page)).evaluate(({ event, target }) => parent.postMessage(JSON.stringify(event), target), { event, target: url });
  await settle(page);
}
async function settle(page) { await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))); }
async function loaded(page, count = 1) {
  await page.waitForFunction((expected) => document.querySelectorAll("#diagram-content .diagram-source").length === expected, count);
  await root(page).getByText("图表已加载到画布。", { exact: true }).last().waitFor();
  // On phones the canvas is behind the assistant, but its acknowledged state must still be ready.
  await root(page).locator('.workspace-status[data-phase="ready"]').waitFor({ state: "attached" });
  // Empty drafts intentionally disable Send; the pending-canvas marker is the acknowledgement gate.
  await root(page).getByText("等待画布确认，本次结果尚未保存", { exact: true }).waitFor({ state: "hidden" });
}
async function archive(page) {
  return page.evaluate((base) => {
    const userId = localStorage.getItem("huassh:diagram-user:v1");
    const key = `huassh:diagram-archive:v1:${encodeURIComponent(base + "|" + userId)}:diagram:100004`;
    return JSON.parse(localStorage.getItem(key));
  }, BASE);
}
function bookmark(page, id) { return root(page).locator(`.bookmark-item[data-bookmark-id="${id}"]`); }
async function showBookmark(page, id) {
  const item = bookmark(page, id);
  if (!await item.isVisible()) await root(page).getByRole("button", { name: "展开对话书签", exact: true }).click();
  await item.waitFor({ state: "visible" });
  return item;
}
async function newConversation(page) { await root(page).getByRole("button", { name: "新建对话", exact: true }).click(); }
async function downloadText(page, action) {
  const event = page.waitForEvent("download");
  await action();
  const download = await event;
  assert.equal(await download.failure(), null);
  return { name: download.suggestedFilename(), content: await readFile(await download.path(), "utf8") };
}

test("简单示例只填草稿，六节点含完整分支且限制画幅；明确发送才创建会话，新建后恢复入口", async () => {
  const app = await open();
  try {
    await ready(app.page);
    const examples = root(app.page).getByRole("group", { name: "绘图示例", exact: true });
    const input = root(app.page).getByRole("textbox", { name: "输入消息", exact: true });
    const cases = [
      { title: "绘制请假审批流程图", steps: "开始 → 提交请假 → 审批通过？", branches: "是 → 通知通过 → 结束；否 → 通知驳回 → 同一个结束节点。" },
      { title: "绘制文件格式校验流程图", steps: "开始 → 选择文件 → 格式符合要求？", branches: "是 → 接收文件 → 结束；否 → 提示格式错误 → 同一个结束节点。" },
    ];
    assert.deepEqual(await examples.getByRole("button").allTextContents(), cases.map((item) => item.title));
    for (const [index, item] of cases.entries()) {
      await examples.getByRole("button", { name: item.title, exact: true }).click();
      const draft = await input.inputValue();
      assert.match(draft, /只用 6 个节点/);
      assert(draft.includes(item.steps) && draft.includes(item.branches), "Both branches must reach the shared end");
      assert.match(draft, /从左到右布局/);
      assert.match(draft, /不超过 700×360/);
      assert.match(draft, /不要增加其他节点、泳道或说明/);
      assert(draft.length < 200, "Keep the introductory prompt compact");
      assert.equal(await input.evaluate((node) => document.activeElement === node), true);
      assert.equal(sessions(app).length, index, "Filling an example must not create a session");
      assert.equal(chats(app).length, index, "Filling an example must not call the model");
      // Drafts remain editable; send the user's actual text, not a hidden example payload.
      const edited = draft + "\n使用蓝色处理节点。";
      await input.fill(edited);
      await root(app.page).getByRole("button", { name: "发送消息", exact: true }).click();
      await loaded(app.page);
      assert.equal(sessions(app).length, index + 1);
      assert.equal(chats(app).length, index + 1);
      assert.equal(chats(app).at(-1).body.message, edited);
      assert.equal(await examples.count(), 0);
      await newConversation(app.page);
      await examples.waitFor();
      assert.equal(await input.inputValue(), "");
    }
  } finally { await app.close(); }
});

test("简单示例在桌面和窄屏完整可见、不遮挡输入和发送按钮", async () => {
  const app = await open();
  try {
    await ready(app.page);
    const shots = join(ROOT, "test-results");
    await mkdir(shots, { recursive: true });
    for (const [width, height] of [[1440, 960], [390, 844], [320, 700]]) {
      await app.page.setViewportSize({ width, height });
      await root(app.page).getByRole("button", { name: "绘制文件格式校验流程图", exact: true }).click();
      await settle(app.page);
      const layout = await root(app.page).evaluate((element) => {
        const box = (node) => {
          const rect = node.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        };
        return { width: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth,
          examples: [...element.querySelectorAll(".composer-suggestion")].map((node) => ({ ...box(node),
            text: box(node.querySelector("span")), clipped: node.scrollWidth > node.clientWidth })),
          input: box(element.querySelector(".composer-input")), send: box(element.querySelector(".send-button")) };
      });
      assert.equal(layout.examples.length, 2);
      assert(layout.scroll <= layout.width, JSON.stringify(layout));
      for (const item of layout.examples) {
        assert(item.left >= 0 && item.right <= width + 1 && item.top >= 0 && item.bottom <= layout.input.top + 1, JSON.stringify(layout));
        assert(!item.clipped && item.text.left >= item.left && item.text.right <= item.right && item.text.bottom <= item.bottom, JSON.stringify(layout));
      }
      assert(layout.send.bottom <= height + 1 && layout.send.right <= width + 1, JSON.stringify(layout));
      await app.page.screenshot({ path: join(shots, `diagram-examples-${width}.png`), fullPage: true });
    }
    assert.equal(sessions(app).length, 0);
    assert.equal(chats(app).length, 0);
  } finally { await app.close(); }
});

test("绘图首次加载明确采用页面主题，不跟随相反的系统主题；刷新后主题保持", async () => {
  for (const theme of ["dark", "light"]) {
    const app = await open({ initScript: theme === "light"
      ? () => localStorage.setItem("huassh:theme:v1", "light")
      : () => localStorage.setItem("huassh:theme:v1", "dark") });
    try {
      await app.page.emulateMedia({ colorScheme: theme === "dark" ? "light" : "dark" });
      await ready(app.page);
      let frame = await editor(app.page);
      await frame.waitForFunction((dark) => window.dark === dark, theme === "dark");
      assert.equal(new URL(frame.url()).searchParams.get("dark"), theme === "dark" ? "1" : "0");
      assert.equal(await app.page.locator(".workspace").getAttribute("data-theme"), theme);
      assert.equal(await frame.evaluate(() => window.commands.find((item) => item.action === "load").dark), theme === "dark");
      await app.page.reload();
      await activate(app.page);
      frame = await editor(app.page);
      await frame.waitForFunction((dark) => window.dark === dark, theme === "dark");
      assert.equal(await app.page.locator(".workspace").getAttribute("data-theme"), theme);
      assert.equal(chats(app).length, 0);
    } finally { await app.close(); }
  }
});

test("连续切换主题只设置编辑器外观，不重建 iframe、不重载或丢失未 autosave 的图、撤销与视图", async () => {
  const app = await open();
  try {
    await ready(app.page);
    await send(app.page, "主题切换保留手绘图");
    await loaded(app.page);
    const frame = await editor(app.page);
    const host = await root(app.page).locator(".editor-host iframe").elementHandle();
    const frameUrl = frame.url();
    const loads = await frame.evaluate(() => window.loads.length);
    const stored = await archive(app.page);
    const manual = SECOND_XML.replaceAll("采购", "未保存的手绘节点");
    // 不发送 autosave，验证切换没有用父页面的旧 XML 覆盖编辑器当前数据。
    await frame.evaluate((xml) => { window.currentXml = xml; window.undo = ["move", "edit"]; window.view = { scale: 1.6, x: 110, y: 85 }; }, manual);
    await root(app.page).getByRole("textbox", { name: "输入消息", exact: true }).fill("保留草稿");
    await mkdir(join(ROOT, "test-results"), { recursive: true });
    for (const theme of ["light", "dark", "light", "dark"]) {
      await app.page.getByRole("button", { name: "切换主题", exact: true }).click();
      await frame.waitForFunction((dark) => window.dark === dark, theme === "dark");
      assert.equal(await app.page.locator(".workspace").getAttribute("data-theme"), theme);
      assert(await host.evaluate((element) => element.isConnected && element === document.querySelector("#diagram-content iframe")));
      assert.equal(frame.url(), frameUrl);
      assert.deepEqual(await frame.evaluate(() => ({ xml: window.currentXml, loads: window.loads.length, undo: window.undo, view: window.view })),
        { xml: manual, loads, undo: ["move", "edit"], view: { scale: 1.6, x: 110, y: 85 } });
      assert.equal(await root(app.page).getByRole("textbox", { name: "输入消息", exact: true }).inputValue(), "保留草稿");
      assert.deepEqual(await archive(app.page), stored);
      await app.page.screenshot({ path: join(ROOT, "test-results", `diagram-theme-${theme}-desktop.png`) });
    }
    for (const width of [390, 320]) {
      await app.page.setViewportSize({ width, height: 844 });
      for (const theme of ["light", "dark"]) {
        await app.page.getByRole("button", { name: "切换主题", exact: true }).click();
        // 手机聊天覆盖画布时 iframe 的 rAF 会暂停，用定时轮询验证消息仍然同步。
        await frame.waitForFunction((dark) => window.dark === dark, theme === "dark", { polling: 25 });
        assert.equal(await app.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await app.page.screenshot({ path: join(ROOT, "test-results", `diagram-theme-${theme}-${width}.png`) });
        await root(app.page).locator(".chat-panel").getByRole("button", { name: "收起对话", exact: true }).click();
        await app.page.screenshot({ path: join(ROOT, "test-results", `diagram-theme-${theme}-canvas-${width}.png`) });
        await root(app.page).getByRole("button", { name: "展开流程助手", exact: true }).click();
      }
    }
    const file = await downloadText(app.page, async () => {
      await root(app.page).locator(".chat-panel").getByRole("button", { name: "收起对话", exact: true }).click();
      await root(app.page).getByRole("button", { name: "下载 drawio", exact: true }).click();
    });
    assert.equal(file.content, manual);
    assert.equal(chats(app).length, 1);
    assert.equal(sessions(app).length, 1);
  } finally { await app.close(); }
});

test("初始化或加载中切主题，迟到的 load 不能把画布改回旧主题；重连仍使用最新主题", async () => {
  const app = await open({ editorInitDelay: 500, editorAck: false });
  try {
    await app.page.goto(url);
    await app.page.getByRole("tab", { name: "流程图", exact: true }).click();
    await root(app.page).locator(".editor-host iframe").waitFor({ state: "attached" });
    await app.page.getByRole("button", { name: "切换主题", exact: true }).click();
    const frame = await editor(app.page);
    await frame.waitForFunction(() => window.dark === false);
    assert.equal(await frame.evaluate(() => window.commands.find((item) => item.action === "load").dark), false);
    await app.page.getByRole("button", { name: "切换主题", exact: true }).click();
    await frame.waitForFunction(() => window.dark === true);
    // 模拟旧 load 在主题动作之后才应用旧外观并回包；宿主应在确认时重新对齐当前主题。
    await frame.evaluate((target) => {
      window.dark = false;
      parent.postMessage(JSON.stringify({ event: "load", xml: window.currentXml }), target);
    }, url);
    await frame.waitForFunction(() => window.dark === true);
    await root(app.page).locator('.workspace-status[data-phase="ready"]').waitFor();
    await send(app.page, "加载失败后切主题再重连");
    await root(app.page).getByText("图表已生成，等待画布加载。", { exact: true }).waitFor();
    await editorEvent(app.page, { event: "load", error: "fixture failure" });
    await app.page.getByRole("button", { name: "切换主题", exact: true }).click();
    await root(app.page).getByRole("button", { name: "重新连接", exact: true }).click();
    const replacement = await editor(app.page);
    await replacement.waitForFunction(() => window.dark === false);
    assert.equal(await replacement.evaluate(() => window.commands.find((item) => item.action === "load").dark), false);
    await replacement.evaluate((target) => parent.postMessage(JSON.stringify({ event: "load", xml: window.currentXml }), target), url);
    await loaded(app.page);
    assert.equal((await archive(app.page)).bookmarks[0].diagram.xml, XML);
  } finally { await app.close(); }
});

test("流程图左入口懒加载；统一 8092 本地代理；独立本地身份且无需登录", async () => {
  for (const path of ROUTES) {
    const options = config.server.proxy[path];
    assert.equal(options?.target, BASE, `Missing real Vite proxy route: ${path}`);
    assert.equal(options.bypass({ socket: { remoteAddress: "192.0.2.1" } }), false);
    assert.equal(options.bypass({ socket: { remoteAddress: "127.0.0.1" } }), undefined);
  }
  const app = await open();
  try {
    await app.page.goto(url);
    await app.page.getByRole("tab", { name: "流程图", exact: true }).waitFor();
    assert.equal(await root(app.page).locator(".diagram-root").count(), 0);
    assert.equal(app.requests.filter((request) => request.includes("/src/diagram/") || request.startsWith(EDITOR_ORIGIN)).length, 0);
    assert.equal(sessions(app).length, 0);
    assert.equal(await app.page.locator('#right-sidebar option[value="100004"]').count(), 0);
    await activate(app.page);
    assert.equal(await app.page.getByRole("tab", { name: "流程图", exact: true }).getAttribute("aria-controls"), "diagram-content");
    assert.equal(new URL(app.page.url()).pathname, "/");
    assert.equal(await app.page.getByRole("textbox", { name: "密码", exact: true }).count(), 0);
    await send(app.page, "首次绘图");
    await loaded(app.page);
    const call = chats(app)[0];
    assert.deepEqual(Object.keys(sessions(app)[0].body).sort(), ["agentId", "userId"]);
    assert.equal(sessions(app)[0].body.userId, call.body.userId);
    assert.equal((await archive(app.page)).userId, `${BASE}|${call.body.userId}`);
    assert.equal(call.body.sessionId, "fixture-session-1");
    assert(app.calls.every((item) => !item.headers.authorization && !item.headers.cookie));
    assert(app.requests.filter((request) => request.includes("/api/v1/")).every((request) => new URL(request).origin === url));
  } finally { await app.close(); }
});

test("切换绘图不卸载 SSH；返回后终端输入、AI 绑定、绘图草稿和 iframe 都保留", async () => {
  const app = await open({ ssh: true });
  try {
    await app.page.goto(url);
    await app.page.getByRole("button", { name: "连接 测试终端 A", exact: true }).click();
    await app.page.locator("#terminal-panel .xterm-rows").getByText("SSH fixture ready", { exact: false }).waitFor();
    const terminal = await app.page.locator("#terminal-panel .xterm").elementHandle();
    await app.page.locator("#right-sidebar select").selectOption("100000");
    await app.page.getByLabel("AI 对话输入").fill("SSH 独立草稿");
    await activate(app.page);
    await send(app.page, "绘图请求不能携带终端编号");
    await loaded(app.page);
    const frameElement = await root(app.page).getByTitle("draw.io 流程图编辑器", { exact: true }).elementHandle();
    await root(app.page).getByRole("textbox", { name: "输入消息", exact: true }).fill("保留绘图草稿");
    await app.page.getByRole("tab", { name: "服务器", exact: true }).click();
    assert(await terminal.evaluate((node) => node.isConnected));
    assert.equal(await app.page.getByLabel("AI 对话输入").inputValue(), "SSH 独立草稿");
    await app.page.locator("#terminal-panel .xterm-helper-textarea").focus();
    await app.page.keyboard.type("pwd");
    await app.page.keyboard.press("Enter");
    await until(() => app.calls.find((call) => call.path.endsWith("/write") && call.body.input === "\r"), "SSH input after diagram navigation");
    await app.page.locator("#right-sidebar").getByRole("button", { name: "发送消息", exact: true }).click();
    await app.page.locator("#right-sidebar .message-assistant").getByText("SSH 会话保持正常", { exact: true }).waitFor();
    const sshChat = app.calls.find((call) => call.path === "/api/v1/chat_stream");
    assert.equal(sshChat.body.terminalSessionId, "fixture-pty-a");
    assert.notEqual(sshChat.body.userId, chats(app)[0].body.userId);
    assert.equal(Object.hasOwn(chats(app)[0].body, "terminalSessionId"), false);
    await activate(app.page);
    assert(await frameElement.evaluate((node) => node.isConnected));
    assert.equal(await root(app.page).getByRole("textbox", { name: "输入消息", exact: true }).inputValue(), "保留绘图草稿");
    assert.equal(app.calls.filter((call) => call.path.endsWith("/open")).length, 1);
    assert.equal(app.calls.filter((call) => /\/(close|disconnect)$/.test(call.path)).length, 0);
  } finally { await app.close(); }
});

test("真实 NDJSON 流驱动规划与并行检查；UTF-8 分片、末行无换行，内部参数不展示或入档", async () => {
  const app = await open({ manualProgress: true });
  try {
    await ready(app.page);
    await send(app.page, "规划审批流程");
    const stream = await until(() => app.streams[0], "progress HTTP stream");
    const progress = root(app.page).locator(".run-progress");
    await progress.getByText("等待后端接收", { exact: true }).waitFor();
    stream.send({ kind: "accepted" });
    stream.send({ kind: "stage", id: 1, stage: "plan", status: "running", thought: "hidden-internal-thought" });
    await progress.locator(".run-stage-current").getByText("分析需求", { exact: true }).waitFor();
    await progress.getByText(/已等待 [1-9]\d* 秒/).waitFor();
    stream.send({ kind: "stage", id: 1, stage: "plan", status: "finished" });
    stream.send({ kind: "stage", id: 2, stage: "logic-review", status: "running" });
    stream.send({ kind: "stage", id: 3, stage: "layout-review", status: "running" });
    await progress.locator(".run-stage-current").getByText("检查业务逻辑、检查图表布局", { exact: true }).waitFor();
    assert.equal((await archive(app.page)).bookmarks[0].messages.length, 0);
    stream.send({ kind: "stage", id: 2, stage: "logic-review", status: "finished" });
    stream.send({ kind: "stage", id: 3, stage: "layout-review", status: "finished" });
    await stream.split({ kind: "result", content: XML });
    stream.end();
    await loaded(app.page);
    assert.equal(chats(app).length, 1);
    assert.equal((await archive(app.page)).bookmarks[0].diagram.xml, XML);
    assert.equal(await progress.getAttribute("open"), null);
    await progress.locator("summary").click();
    await progress.getByText("执行完成", { exact: true }).waitFor();
    assert.doesNotMatch(await root(app.page).innerText(), /hidden-internal-thought|logic-review/);
    assert.doesNotMatch(JSON.stringify(await archive(app.page)), /hidden-internal-thought|logic-review/);
  } finally { await app.close(); }
});

test("user 追问只显示文字、不加载 XML；补充后复用同一 Session 并渲染 drawio 结果", async () => {
  let attempt = 0;
  const app = await open({ chat: async () => ({ content: JSON.stringify(++attempt === 1
    ? { type: "user", content: "需要几个审批节点？", internal: "hidden-internal-field" }
    : attempt === 2 ? { type: "user", content: XML } : { type: "drawio", content: XML }) }) });
  try {
    await ready(app.page);
    const frame = await editor(app.page);
    const initial = await frame.evaluate(() => window.loads.length);
    await send(app.page, "请帮我画图");
    await root(app.page).locator(".message-agent").getByText("需要几个审批节点？", { exact: true }).waitFor();
    await send(app.page, "先确认这个 XML 示例");
    await root(app.page).locator(".message-agent").getByText(XML, { exact: true }).waitFor();
    assert.equal(await frame.evaluate(() => window.loads.length), initial);
    assert.equal(await root(app.page).locator(".diagram-source").count(), 0);
    assert.equal((await archive(app.page)).bookmarks[0].diagram, null);
    await send(app.page, "两个审批节点");
    await loaded(app.page);
    assert.equal(sessions(app).length, 1);
    assert.equal(new Set(chats(app).map((call) => call.body.sessionId)).size, 1);
    assert.equal(await root(app.page).getByText("hidden-internal-field").count(), 0);
    assert.equal((await archive(app.page)).bookmarks[0].messages.length, 6);
  } finally { await app.close(); }
});

test("仅精确 load 确认才保存；autosave/save、旧 XML、加载失败都不能提交，重连可恢复", async () => {
  const app = await open({ editorAck: false });
  try {
    await ready(app.page);
    await send(app.page, "等待画布确认");
    await root(app.page).locator(".diagram-source").waitFor();
    const pending = (await archive(app.page)).bookmarks[0];
    assert.equal(pending.diagram, null);
    assert.equal(pending.sessionId, null);
    assert.deepEqual(pending.messages, []);
    for (const event of [{ event: "autosave", xml: XML }, { event: "save", xml: XML }, { event: "load", xml: SECOND_XML }]) {
      await editorEvent(app.page, event);
      assert.deepEqual((await archive(app.page)).bookmarks[0], pending);
    }
    assert.equal(await (await editor(app.page)).evaluate(() => window.exports.length), 0);
    await editorEvent(app.page, { event: "load", xml: XML, error: "load failed" });
    await root(app.page).getByRole("button", { name: "重新连接", exact: true }).click();
    const frame = await editor(app.page);
    assert.equal(await frame.evaluate(() => window.currentXml), XML);
    await editorEvent(app.page, { event: "load", xml: XML });
    await loaded(app.page);
    const saved = (await archive(app.page)).bookmarks[0];
    assert.equal(saved.diagram.xml, XML);
    assert.equal(saved.messages.length, 2);
    assert.equal(saved.sessionId, chats(app)[0].body.sessionId);
  } finally { await app.close(); }
});

test("重复 XML 每轮仍请求 load 并确认，连续绘图复用 Session，新建对话才创建新 Session", async () => {
  const app = await open();
  try {
    await ready(app.page);
    const frame = await editor(app.page);
    await send(app.page, "审批第一版");
    await loaded(app.page);
    await send(app.page, "重新生成同一审批图");
    await loaded(app.page, 2);
    assert.equal(await frame.evaluate((xml) => window.loads.filter((item) => item === xml).length, XML), 2);
    assert.equal((await archive(app.page)).bookmarks[0].messages.length, 4);
    assert.equal(sessions(app).length, 1);
    assert.equal(chats(app)[0].body.sessionId, chats(app)[1].body.sessionId);
    await newConversation(app.page);
    await send(app.page, "新的独立绘图");
    await loaded(app.page);
    assert.equal(sessions(app).length, 2);
    assert.notEqual(chats(app)[2].body.sessionId, chats(app)[0].body.sessionId);
  } finally { await app.close(); }
});

test("书签新增、切换、更新置顶、刷新恢复和确认删除；不清理其他浏览器数据或重调模型", async () => {
  const app = await open({ chat: async (call) => ({ content: call.body.message.includes("采购") ? SECOND_XML : XML }) });
  try {
    await ready(app.page);
    await app.page.evaluate(() => localStorage.setItem("diagram-test:unrelated", "keep"));
    await send(app.page, "审批流程");
    await loaded(app.page);
    const firstId = (await archive(app.page)).activeId;
    await newConversation(app.page);
    await send(app.page, "采购流程");
    await loaded(app.page);
    const secondId = (await archive(app.page)).activeId;
    assert.deepEqual((await archive(app.page)).bookmarks.map((item) => item.title), ["采购流程", "审批流程"]);
    await (await showBookmark(app.page, firstId)).locator(".bookmark-select").click();
    await loaded(app.page);
    assert.equal(await (await editor(app.page)).evaluate(() => window.currentXml), XML);
    await send(app.page, "细化审批流程");
    await loaded(app.page, 2);
    assert.equal((await archive(app.page)).bookmarks[0].id, firstId);
    const posts = app.calls.filter((call) => call.method === "POST").length;
    await app.page.reload();
    await activate(app.page);
    await loaded(app.page, 2);
    assert.equal((await archive(app.page)).activeId, firstId);
    assert.equal(await root(app.page).locator(".message-user").count(), 2);
    await (await showBookmark(app.page, secondId)).locator(".bookmark-select").click();
    await loaded(app.page);
    assert.equal(await (await editor(app.page)).evaluate(() => window.currentXml), SECOND_XML);
    assert.equal(app.calls.filter((call) => call.method === "POST").length, posts);
    await showBookmark(app.page, secondId);
    app.page.once("dialog", (dialog) => dialog.dismiss());
    await bookmark(app.page, secondId).locator(".bookmark-delete").click();
    assert.equal((await archive(app.page)).bookmarks.length, 2);
    app.page.once("dialog", (dialog) => dialog.accept());
    await bookmark(app.page, secondId).locator(".bookmark-delete").click();
    await until(async () => !(await archive(app.page)).bookmarks.some((item) => item.id === secondId), "delete bookmark");
    app.page.once("dialog", (dialog) => dialog.accept());
    await bookmark(app.page, firstId).locator(".bookmark-delete").click();
    const remaining = await archive(app.page);
    assert.equal(remaining.bookmarks.length, 1);
    assert(![firstId, secondId].includes(remaining.activeId));
    assert.deepEqual(remaining.bookmarks[0].messages, []);
    assert.equal(remaining.bookmarks[0].diagram, null);
    assert.equal(await app.page.evaluate(() => localStorage.getItem("diagram-test:unrelated")), "keep");
    await app.page.reload();
    await activate(app.page);
    assert.equal((await archive(app.page)).bookmarks.some((item) => [firstId, secondId].includes(item.id)), false);
  } finally { await app.close(); }
});

test("双提交只发一次；真实流停止后迟到结果无效，手动重试不重复用户消息", async () => {
  const app = await open({ manualProgress: true });
  try {
    await ready(app.page);
    await root(app.page).getByRole("textbox", { name: "输入消息", exact: true }).fill("取消后重试");
    await root(app.page).locator(".chat-composer").evaluate((form) => { form.requestSubmit(); form.requestSubmit(); });
    const first = await until(() => app.streams[0], "first request");
    first.send({ kind: "accepted" });
    first.send({ kind: "stage", id: 1, stage: "draft", status: "running" });
    await root(app.page).locator(".run-stage-current").getByText("生成图表初稿", { exact: true }).waitFor();
    assert.equal(chats(app).length, 1);
    await root(app.page).getByRole("button", { name: "停止等待", exact: true }).click();
    await root(app.page).getByRole("button", { name: "重试本条", exact: true }).waitFor();
    first.send({ kind: "result", content: SECOND_XML }); first.end();
    await settle(app.page);
    assert.equal(await root(app.page).locator(".diagram-source").count(), 0);
    assert.equal(chats(app).length, 1);
    await root(app.page).getByRole("button", { name: "重试本条", exact: true }).click();
    const second = await until(() => app.streams[1], "manual retry");
    second.send({ kind: "accepted" }); second.send({ kind: "result", content: XML }); second.end();
    await loaded(app.page);
    assert.equal(await root(app.page).locator(".message-user").count(), 1);
    assert.equal(sessions(app).length, 2);
    assert.notEqual(chats(app)[0].body.sessionId, chats(app)[1].body.sessionId);
    assert.equal((await archive(app.page)).bookmarks[0].diagram.xml, XML);
  } finally { await app.close(); }
});

test("新建/删除待处理书签后，迟到 HTTP 与旧 load 确认不能污染或复活书签", async () => {
  const gate = deferred();
  const entered = deferred();
  let attempt = 0;
  const app = await open({ editorAck: false, chat: async () => {
    if (++attempt === 1) { entered.resolve(); await gate.promise; return { content: XML }; }
    return { content: SECOND_XML };
  } });
  try {
    await ready(app.page);
    const oldId = (await archive(app.page)).activeId;
    await send(app.page, "旧请求");
    await entered.promise;
    await newConversation(app.page);
    gate.resolve();
    await send(app.page, "新请求");
    await root(app.page).locator(".diagram-source").waitFor();
    const newId = (await archive(app.page)).activeId;
    await editorEvent(app.page, { event: "load", xml: XML });
    assert.equal((await archive(app.page)).bookmarks.find((item) => item.id === newId).diagram, null);
    await editorEvent(app.page, { event: "load", xml: SECOND_XML });
    await loaded(app.page);
    assert.equal(await root(app.page).locator(".message-user").count(), 1);
    await showBookmark(app.page, oldId);
    app.page.once("dialog", (dialog) => dialog.accept());
    await bookmark(app.page, oldId).locator(".bookmark-delete").click();
    await editorEvent(app.page, { event: "load", xml: XML });
    const saved = await archive(app.page);
    assert(!saved.bookmarks.some((item) => item.id === oldId));
    assert.equal(saved.bookmarks.find((item) => item.id === newId).diagram.xml, SECOND_XML);
    assert.equal(chats(app).length, 2);
  } finally { gate.resolve(); await app.close(); }
});

test("指定 100004 缺失不回退；刷新恢复后必须使用新 Session", async () => {
  let missing = false;
  const app = await open({ list: async () => envelope(missing ? AGENTS.filter((agent) => agent.agentId !== "100004") : AGENTS) });
  try {
    await ready(app.page);
    await send(app.page, "保留第一轮");
    await loaded(app.page);
    missing = true;
    await root(app.page).getByRole("button", { name: "刷新智能体列表", exact: true }).click();
    await root(app.page).locator(".agent-list-error").filter({ hasText: "100004" }).waitFor();
    await root(app.page).getByRole("textbox", { name: "输入消息", exact: true }).fill("不能错发给 SSH Agent");
    assert(await root(app.page).getByRole("button", { name: "发送消息", exact: true }).isDisabled());
    assert.equal(chats(app).length, 1);
    assert.equal(await root(app.page).locator(".agent-identity").getAttribute("data-agent-id"), null);
    missing = false;
    await root(app.page).getByRole("button", { name: "刷新智能体列表", exact: true }).click();
    await root(app.page).locator('.agent-identity[data-agent-id="100004"][data-state="ready"]').waitFor();
    await send(app.page, "恢复后继续");
    await loaded(app.page, 2);
    assert.equal(sessions(app).length, 2);
    assert.notEqual(chats(app)[0].body.sessionId, chats(app)[1].body.sessionId);
  } finally { await app.close(); }
});

test("服务端 Session 失效保留本地历史，不自动重发；手动 retry 才创建新 Session", async () => {
  let attempt = 0;
  const app = await open({ chat: async () => ++attempt === 2 ? { error: "session_expired" } : { content: XML } });
  try {
    await ready(app.page);
    await send(app.page, "原对话");
    await loaded(app.page);
    const originalId = (await archive(app.page)).activeId;
    await app.page.reload();
    await activate(app.page);
    await loaded(app.page);
    await send(app.page, "继续原对话");
    await root(app.page).getByText(/不会自动恢复模型的旧上下文/).waitFor();
    assert.equal(chats(app).length, 2);
    assert.equal(sessions(app).length, 1);
    assert.equal((await archive(app.page)).bookmarks[0].messages.length, 2);
    assert.equal((await archive(app.page)).bookmarks[0].sessionId, null);
    await root(app.page).getByRole("button", { name: "重试本条", exact: true }).click();
    await loaded(app.page, 2);
    assert.equal(sessions(app).length, 2);
    assert.equal((await archive(app.page)).activeId, originalId);
    assert.equal(await root(app.page).locator(".message-user").count(), 2);
    assert.notEqual(chats(app)[1].body.sessionId, chats(app)[2].body.sessionId);
  } finally { await app.close(); }
});

test("特殊中文/XML 文字安全显示；损坏 XML、外部实体与恶意回复不覆盖旧画布", async () => {
  const safe = XML.replace('value="审批"', 'value="审批 &amp; &lt;b&gt;中文🙂&lt;/b&gt; &quot;引号&quot;"');
  const replies = [XML, '<img src=x onerror="window.__diagramUnsafe=true">',
    JSON.stringify({ type: "drawio", content: "<mxfile><diagram>" }),
    JSON.stringify({ type: "drawio", content: '<!DOCTYPE mxfile [<!ENTITY attack SYSTEM "https://diagram-evil.invalid/entity">]>' + XML }),
    JSON.stringify({ type: "unknown", content: SECOND_XML }), '{"type":"drawio","content":',
    "```json\n" + JSON.stringify({ type: "drawio", content: safe }) + "\n```"];
  let attempt = 0;
  const app = await open({ chat: async () => ({ content: replies[attempt++] }) });
  try {
    await ready(app.page);
    await send(app.page, "有效图表");
    await loaded(app.page);
    const frame = await editor(app.page);
    const initial = await frame.evaluate(() => window.loads.length);
    await send(app.page, "恶意普通文字");
    await root(app.page).locator(".message-agent").getByText(replies[1], { exact: true }).waitFor();
    assert.equal(await root(app.page).locator(".message-bubble img").count(), 0);
    for (let index = 2; index < replies.length - 1; index++) {
      await send(app.page, `拒绝不可信结果 ${index}`);
      await app.page.waitForFunction((count) => document.querySelectorAll("#diagram-content .diagram-warning").length === count, index - 1);
      assert.equal(await frame.evaluate(() => window.currentXml), XML);
      assert.equal(await frame.evaluate(() => window.loads.length), initial);
    }
    assert.equal(await app.page.evaluate(() => window.__diagramUnsafe), undefined);
    await send(app.page, "有效特殊字符图表");
    await loaded(app.page, 2);
    assert.equal(await frame.evaluate(() => window.currentXml), safe);
    assert.equal((await archive(app.page)).bookmarks[0].diagram.xml, safe);
  } finally { await app.close(); }
});

test("message 同时校验 origin 和 source；错误窗口不能确认保存、改图或触发导出", async () => {
  const app = await open({ editorAck: false });
  const downloads = [];
  app.page.on("download", (download) => downloads.push(download));
  try {
    await ready(app.page);
    await send(app.page, "跨窗口边界");
    await root(app.page).locator(".diagram-source").waitFor();
    const frame = await editor(app.page);
    await app.page.evaluate(() => {
      for (const [name, src] of [["rogue-diagram", "https://embed.diagrams.net/rogue"], ["evil-diagram", "https://diagram-evil.invalid/rogue"]]) {
        const frame = document.createElement("iframe"); frame.name = name; frame.src = src; frame.hidden = true; document.body.append(frame);
      }
    });
    const rogue = await until(() => app.page.frame({ name: "rogue-diagram" }), "same-origin wrong-source window");
    const evil = await until(() => app.page.frame({ name: "evil-diagram" }), "wrong-origin window");
    await rogue.waitForLoadState(); await evil.waitForLoadState();
    const hostileEvents = [{ event: "load", xml: XML }, { event: "autosave", xml: SECOND_XML }, { event: "save", xml: SECOND_XML },
      { event: "export", data: "data:image/svg+xml," + encodeURIComponent(SVG) }];
    for (const sender of [rogue, evil]) await sender.evaluate(({ events, target }) => {
      for (const event of events) parent.postMessage(JSON.stringify(event), target);
    }, { events: hostileEvents, target: url });
    await settle(app.page);
    assert.equal((await archive(app.page)).bookmarks[0].diagram, null);
    assert.equal(await frame.evaluate(() => window.exports.length), 0);
    assert.equal(downloads.length, 0);
    await editorEvent(app.page, { event: "load", xml: XML });
    await loaded(app.page);
    await frame.evaluate((target) => {
      for (const value of ["not json", "null", "[]", { event: "load", xml: "wrong" }]) parent.postMessage(value, target);
    }, url);
    const manual = SECOND_XML.replaceAll("采购", "手动编辑");
    await frame.evaluate((xml) => { window.currentXml = xml; }, manual);
    await editorEvent(app.page, { event: "autosave", xml: manual });
    const drawio = await downloadText(app.page, () => root(app.page).getByRole("button", { name: "下载 drawio", exact: true }).click());
    assert.equal(drawio.content, manual);
    assert.match(drawio.name, /\.drawio$/);
    assert.equal(await frame.evaluate(() => window.exports.at(-1).format), "xml");
    assert.equal((await archive(app.page)).bookmarks[0].diagram.xml, XML, "Manual editor snapshot is not an AI load acknowledgement");
  } finally { await app.close(); }
});

test("SVG 导出失败可重试；save 共用导出协议；drawio 导入和最新快照不调模型", async () => {
  const app = await open({ failExports: 1 });
  try {
    await ready(app.page);
    await send(app.page, "导出审批图");
    await loaded(app.page);
    const frame = await editor(app.page);
    await root(app.page).getByRole("button", { name: "导出 SVG", exact: true }).click();
    await root(app.page).getByRole("alert").filter({ hasText: /SVG|导出/ }).waitFor();
    assert(await root(app.page).getByRole("button", { name: "导出 SVG", exact: true }).isEnabled());
    const svg = await downloadText(app.page, () => root(app.page).getByRole("button", { name: "导出 SVG", exact: true }).click());
    assert.match(svg.name, /\.svg$/);
    assert.equal(svg.content, SVG);
    assert.equal(await frame.evaluate(() => window.exports.at(-1).format), "xmlsvg");
    const savedSvg = await downloadText(app.page, () => editorEvent(app.page, { event: "save", xml: XML }));
    assert.equal(savedSvg.content, SVG);
    const chooser = app.page.waitForEvent("filechooser");
    await root(app.page).getByRole("button", { name: "导入流程图", exact: true }).click();
    await (await chooser).setFiles({ name: "采购.drawio", mimeType: "application/xml", buffer: Buffer.from(SECOND_XML) });
    await frame.waitForFunction((xml) => window.currentXml === xml, SECOND_XML);
    await root(app.page).locator('.workspace-status[data-phase="ready"]').waitFor();
    // Deliberately omit autosave: download must ask the iframe for its newest snapshot.
    const latest = SECOND_XML.replaceAll("采购", "尚未 autosave 的最新编辑");
    await frame.evaluate((xml) => { window.currentXml = xml; }, latest);
    const drawio = await downloadText(app.page, () => root(app.page).getByRole("button", { name: "下载 drawio", exact: true }).click());
    assert.equal(drawio.content, latest);
    assert.equal(await frame.evaluate(() => window.exports.at(-1).format), "xml");
    assert.equal(chats(app).length, 1);
    assert.equal(sessions(app).length, 1);
  } finally { await app.close(); }
});

test("1440/390/320 桌面手机截图：画布非零、进度和输入可见，书签抽屉与收起保留草稿且不溢出", async () => {
  const app = await open({ manualProgress: true });
  try {
    await ready(app.page);
    await send(app.page, "长标题审批流程_" + "A".repeat(80));
    const stream = await until(() => app.streams[0], "layout progress stream");
    stream.send({ kind: "accepted" });
    stream.send({ kind: "stage", id: 1, stage: "logic-review", status: "running" });
    stream.send({ kind: "stage", id: 2, stage: "layout-review", status: "running" });
    await root(app.page).locator(".run-stage-current").getByText("检查业务逻辑、检查图表布局", { exact: true }).waitFor();
    const shots = join(ROOT, "test-results");
    await mkdir(shots, { recursive: true });
    async function bounds() {
      const values = await root(app.page).evaluate((element) => {
        const rect = (selector) => {
          const box = element.querySelector(selector)?.getBoundingClientRect();
          return box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height } : null;
        };
        return { width: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth,
          editor: rect(".editor-host iframe"), send: rect(".send-button"), input: rect(".chat-input"), current: rect(".run-stage-current") };
      });
      assert(values.scroll <= values.width, JSON.stringify(values));
      assert(values.editor?.width > 0 && values.editor.height > 0, JSON.stringify(values));
      assert(values.editor.left >= 0 && values.editor.right <= values.width + 1, JSON.stringify(values));
      assert(values.send?.left >= 0 && values.send.right <= values.width + 1 && values.send.bottom <= values.height + 1, JSON.stringify(values));
      assert(values.current?.top >= 0 && values.current.bottom <= values.height + 1, JSON.stringify(values));
    }
    for (const [width, height] of [[1440, 960], [390, 844], [320, 700]]) {
      await app.page.setViewportSize({ width, height });
      await settle(app.page);
      await bounds();
      await app.page.screenshot({ path: join(shots, `diagram-progress-${width}.png`), fullPage: true });
    }
    stream.send({ kind: "result", content: XML }); stream.end();
    await loaded(app.page);
    for (const [width, height] of [[1440, 960], [390, 844], [320, 700]]) {
      await app.page.setViewportSize({ width, height });
      const input = root(app.page).getByRole("textbox", { name: "输入消息", exact: true });
      await input.fill("保留手机绘图草稿");
      // The phone canvas toolbar is intentionally behind chat; use the visible chat header close.
      await root(app.page).locator(".chat-panel").getByRole("button", { name: "收起对话", exact: true }).click();
      assert((await root(app.page).locator(".editor-host iframe").boundingBox()).width > 0);
      await app.page.screenshot({ path: join(shots, `diagram-canvas-${width}.png`), fullPage: true });
      await root(app.page).getByRole("button", { name: "展开流程助手", exact: true }).click();
      assert.equal(await input.inputValue(), "保留手机绘图草稿");
      if (width < 600) {
        const toggle = root(app.page).getByRole("button", { name: "展开对话书签", exact: true });
        await toggle.click();
        assert.equal(await toggle.getAttribute("aria-expanded"), "true");
        await app.page.screenshot({ path: join(shots, `diagram-bookmarks-${width}.png`), fullPage: true });
        await root(app.page).getByRole("button", { name: "收起对话书签", exact: true }).press("Escape");
        assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      }
      const layout = await input.evaluate((node) => ({ width: innerWidth, scroll: document.documentElement.scrollWidth,
        right: node.getBoundingClientRect().right, send: document.querySelector("#diagram-content .send-button").getBoundingClientRect().bottom, height: innerHeight }));
      assert(layout.scroll <= layout.width && layout.right <= layout.width + 1 && layout.send <= layout.height + 1, JSON.stringify(layout));
      await app.page.screenshot({ path: join(shots, `diagram-workbench-${width}.png`), fullPage: true });
    }
    assert.equal(chats(app).length, 1);
  } finally { await app.close(); }
});
