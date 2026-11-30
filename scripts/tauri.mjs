import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const cli = createRequire(import.meta.url)("@tauri-apps/cli");
const binary = process.platform === "win32" ? "cargo.exe" : "cargo";
const candidates = [process.env.CARGO_HOME, join(homedir(), ".cargo")].filter(Boolean);
const cargoBin = candidates.map((home) => resolve(home, "bin")).find((bin) => existsSync(join(bin, binary)));

if (cargoBin) {
  // 旧 PowerShell/IDE 会话可能还没继承 Rust 安装后的 PATH，只补当前进程和子进程。
  const key = Object.keys(process.env).find((name) => name.toLowerCase() === "path") ?? "PATH";
  process.env[key] = [cargoBin, process.env[key]].filter(Boolean).join(delimiter);
}

try {
  await cli.run(process.argv.slice(2), "npm run tauri");
} catch (error) {
  cli.logError(error.message);
  process.exitCode = 1;
}
