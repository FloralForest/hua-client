import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright";
import { createServer, resolveConfig } from "vite";

test("默认 AI 请求真实经过 Vite 代理，不再回退为 HTML；代理仍拒绝非本机访问", async () => {
  const calls = [];
  const backend = createHttpServer(async (request, response) => {
    const buffers = [];
    for await (const chunk of request) buffers.push(chunk);
    const body = buffers.length ? JSON.parse(Buffer.concat(buffers).toString()) : undefined;
    calls.push({ path: request.url, method: request.method, body });
    const json = (data) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ code: "0000", data }));
    };
    if (request.url === "/api/v1/ssh/connection_list") return json([]);
    if (request.url.startsWith("/api/v1/ssh/files?")) return json({ path: "/远程目录", parent: "/", entries: [], truncated: false });
    if (request.url === "/api/v1/query_ai_agent_config_list") return json([{ agentId: "proxy-agent", agentName: "代理测试智能体" }]);
    if (request.url === "/api/v1/create_session") return json({ sessionId: "proxy-session" });
    if (request.url === "/api/v1/chat_stream") {
      response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
      response.end(`event: done\ndata: ${JSON.stringify({ event: "done", content: "代理对接成功" })}\n\n`);
      return;
    }
    if (request.url === "/api/v1/chat_progress") {
      if (request.headers.accept !== "application/x-ndjson") { response.writeHead(406); response.end(); return; }
      response.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
      response.end(JSON.stringify({ kind: "accepted" }) + "\n" + JSON.stringify({ kind: "result", content: "绘图代理成功" }) + "\n");
      return;
    }
    response.writeHead(404);
    response.end();
  });
  let vite;
  let browser;
  let cacheDir;
  try {
    await new Promise((resolve) => backend.listen(0, "127.0.0.1", resolve));
    const target = `http://127.0.0.1:${backend.address().port}`;
    const config = await resolveConfig({ logLevel: "silent" }, "serve");
    const routes = ["/api/v1/ssh", "/api/v1/query_ai_agent_config_list", "/api/v1/create_session", "/api/v1/chat_stream", "/api/v1/chat_progress"];
    for (const route of routes) {
      const options = config.server.proxy[route];
      assert.equal(options?.target, "http://127.0.0.1:8092", `缺少生产代理配置 ${route}`);
      assert.equal(options.bypass({ socket: { remoteAddress: "192.0.2.10" } }), false);
      assert.equal(options.bypass({ socket: { remoteAddress: "127.0.0.1" } }), undefined);
    }
    // 只替换代理目标，保留仓库真实路由；浏览器不使用 route 拦截，防止模拟接口掩盖代理遗漏。
    const proxy = Object.fromEntries(Object.entries(config.server.proxy).map(([path, options]) => [path, { ...options, target }]));
    // 单独预构建缓存，避免并行回归互相清理或替换 node_modules/.vite 内的依赖文件。
    cacheDir = await mkdtemp(join(tmpdir(), "huassh-proxy-test-"));
    vite = await createServer({ cacheDir, logLevel: "silent", server: { host: "127.0.0.1", port: 0, hmr: false, proxy } });
    await vite.listen();
    browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`);
    await page.getByRole("option", { name: "代理测试智能体", exact: true }).waitFor({ state: "attached" });
    await page.getByLabel("AI 对话输入").fill("验证真实代理");
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
    await page.locator(".message-assistant").getByText("代理对接成功", { exact: true }).waitFor();
    assert.ok(calls.some(({ path, method }) => path === routes[1] && method === "GET"));
    const session = calls.find(({ path }) => path === routes[2]);
    const chat = calls.find(({ path }) => path === routes[3]);
    assert.equal(session.method, "POST");
    assert.equal(session.body.agentId, "proxy-agent");
    assert.equal(chat.method, "POST");
    assert.equal(chat.body.sessionId, "proxy-session");
    assert.equal(chat.body.message, "验证真实代理");
    assert.equal(calls.filter(({ path }) => path === routes[3]).length, 1);
    // 目录也走真实代理，特殊路径只作为查询参数传递，不携带终端命令或认证凭据。
    const directory = await page.evaluate(async () => {
      const { readRemoteDirectory } = await import("/src/remoteDirectory.ts");
      return readRemoteDirectory("http://127.0.0.1:8092", "proxy-connection", "/中 文's[*]?\\dir", new AbortController().signal);
    });
    assert.equal(directory.path, "/远程目录");
    const listing = calls.find(({ path }) => path.startsWith("/api/v1/ssh/files?"));
    const listingUrl = new URL(listing.path, target);
    assert.equal(listing.method, "GET");
    assert.equal(listing.body, undefined);
    assert.equal(listingUrl.searchParams.get("connectionId"), "proxy-connection");
    assert.equal(listingUrl.searchParams.get("path"), "/中 文's[*]?\\dir");
    const drawing = await page.evaluate(async () => {
      const { chatWithProgress } = await import("/src/diagram/api/agent.ts");
      return chatWithProgress("http://127.0.0.1:8092", { agentId: "100004", userId: "drawing-user", sessionId: "drawing-session", message: "画流程图" }, () => {});
    });
    assert.equal(drawing.content, "绘图代理成功");
    const flow = calls.find(({ path }) => path === routes[4]);
    assert.deepEqual(Object.keys(flow.body).sort(), ["agentId", "userId", "sessionId", "message"].sort());
    assert.equal(flow.body.agentId, "100004");
  } finally {
    await browser?.close();
    await vite?.close();
    if (cacheDir) await rm(cacheDir, { recursive: true, force: true });
    backend.closeAllConnections();
    await new Promise((resolve) => backend.close(resolve));
  }
});
