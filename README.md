# HuaSSH 远程工作台

基于 Tauri、Preact 和 xterm.js 的 SSH 工作台，右侧对接 [huassh-server](https://github.com/FloralForest/huassh-server)。

## 本地启动

```powershell
npm install
npm run tauri dev
```

- 桌面开发需要 Rust、MSVC C++ Build Tools（含 Windows SDK）、WebView2 和 Windows OpenSSH 客户端。
- 只预览页面可运行 `npm run dev`。网页与桌面模式共用 Vite，切换前先停止前一次运行。
- 左侧「服务端」通过 `SshConnectionController` 管理连接及服务端 SSH 会话，需要本机后端和 MySQL。保存密码或私钥前，配置后端的 `HUASSH_SECRET_KEY`。网页不会将凭据存入浏览器。
- 左侧「本机」保留原来的连接列表，不会自动上传。桌面终端和 SFTP 仍使用本机 OpenSSH，不复用服务端会话或凭据；网页预览不提供本机终端。
- 标题栏可以单独开关活动栏、左侧栏、终端和 AI 助手。两侧分隔线支持鼠标拖动；聚焦分隔线后也可用方向键调整。深浅主题同步应用到运行中的终端。
- 左侧「文件目录」打开所选服务器的远程目录；切到「SFTP 传输」可上传或下载普通文件。SFTP 仅限桌面客户端，需要服务器启用 SFTP、主机已在 OpenSSH 中验证，以及可用的密钥或 SSH Agent；不会复用终端输入的密码。上传和下载不覆盖同名文件。
- SSH 管理与 AI 服务默认指向 `http://127.0.0.1:8092`。先用 `dev` 配置启动 `huassh-server-app` 的 `Application`；服务地址可在齿轮中修改，也可以测试 SSH 接口。模型 Key 只在后端配置。
- 对话支持发送按钮或 Ctrl/Command + Enter。AI 只接收手动提交的消息，不读取 SSH 终端，也不会运行命令。

## 验证

```powershell
npm run build
npm test
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

浏览器回归使用已安装的 Chrome，也可用 `CHROME_PATH` 指定浏览器。回归使用本地模拟服务和桌面命令，不连接真实 SSH/SFTP 服务器或模型 API。
