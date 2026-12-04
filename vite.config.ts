import { defineConfig, type ProxyOptions } from "vite";
import preact from "@preact/preset-vite";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

const backendProxy: ProxyOptions = {
  target: "http://127.0.0.1:8092",
  bypass: (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") ? undefined : false,
};

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [preact()],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    // 即使开发服务器绑定了局域网地址，也不能用代理绕过 SSH 接口的本机访问限制。
    // AI 与 SSH 共用本地后端；漏掉 AI 路由会被 Vite 回退成 index.html，导致智能体列表加载失败。
    proxy: Object.fromEntries(["/api/v1/auth", "/api/v1/admin", "/api/v1/ssh", "/api/v1/query_ai_agent_config_list", "/api/v1/create_session", "/api/v1/chat_stream", "/api/v1/chat_progress", "/api/v1/chat/"]
      .map((path) => [path, backendProxy])),
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
