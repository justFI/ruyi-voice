<h1 align="center">Ruyi（如意）</h1>

<p align="center">
  <strong>一句话，替你操作整个桌面。</strong><br>
  跨平台语音与视觉桌面助手 · macOS（Apple 芯片 / Intel）· Windows · Linux
</p>

Ruyi（如意）让你直接说话或打字控制电脑：打开应用、点击、滚动、输入、读取屏幕内容并完成多步任务。本项目基于开源项目 [Opensky](https://github.com/saadkamal/opensky)（MIT 协议，Copyright © 2026 Saad Kamal 及贡献者）构建，并针对中文语音场景、Intel macOS 和 DeepSeek 做了增强。

## 主要特性

- **10 分钟 DeepSeek 免费体验**：打开即用 DeepSeek 视觉理解 + 语音识别（ASR）+ 语音朗读（TTS），无需先准备 API Key；体验结束后可无缝切换自有密钥或其他模型。
- **长句自然说**：说话中途换气停顿会自动拼入同一条语音草稿，停顿约 1 秒或说「执行」即刻提交，不再说一半被截断。
- **智能多任务编排**：执行中继续说话时自动判断关系——相关补充合并到当前任务，独立任务排队顺次执行，冲突指令立即切换，环境杂音自动忽略。
- **实时步骤与历史记录**：每一步点击、滚动、按键、启动应用全程可见；自动保存最近 50 条历史任务，可随时回看或一键重跑。
- **不误暂停，随时急停**：轻碰触控板不会中断任务；按 <kbd>Esc</kbd>、<kbd>Ctrl</kbd> + <kbd>C</kbd> 或说「停下动作」立即停止。
- **坐标修复**：桌面坐标统一归一化到 1000 × 1000，覆盖完整屏幕（含 macOS 菜单栏与 Dock），提升点击命中率。
- **隐私与本地优先**：API 密钥加密保存在本机系统钥匙串；常用本地指令零延迟离线执行，也支持 Ollama、MonstarX Studio、MiniCPM 与本地 Whisper。

## 快速开始

要求 Node.js ≥ 22.13。

```sh
git clone https://github.com/justFI/ruyi-voice.git
cd ruyi-voice
npm ci
npm start
```

启动后按 <kbd>Option</kbd> + <kbd>Space</kbd>（macOS）或 <kbd>Ctrl</kbd> + <kbd>Space</kbd>（Windows / Linux）呼出指令栏。

1. **选择连接方式**：进入 **Settings → Connection**，选择 **Ruyi Free Trial**（DeepSeek 10 分钟免费体验）、填入自己的 DeepSeek API Key、复用本机 ChatGPT Codex 登录，或选择 Gemini / OpenRouter / OpenAI / Vercel / 本地模型。
2. **授权权限**（macOS）：在系统设置中开启 **辅助功能（Accessibility）**、**屏幕录制（Screen Recording）** 和 **麦克风**，按提示重启应用。
3. **开始使用**：可直接语音输入，也可在指令栏中输入文字（例如「打开浏览器」「向下滚动」「截图」）。首次使用建议先在 **Settings → Permissions** 中检查权限。

## 支持的模型与连接

| 连接方式 | 说明 | 所需配置 |
| --- | --- | --- |
| Ruyi Free Trial（DeepSeek） | 10 分钟免费体验 DeepSeek Flash 视觉 + 语音 | 无，默认使用试用中继 |
| DeepSeek | 自带 DeepSeek 官方 API，支持看图、ASR、TTS | `DEEPSEEK_API_KEY` 或在设置中填入密钥 |
| ChatGPT · Codex | 复用本机已登录的 Codex 账号，无需单独购买 API 额度 | 已登录的 Codex CLI |
| Google Gemini Live | 实时音频与屏幕流，支持 Google AI Studio 或 OpenRouter | `GEMINI_API_KEY` / `OPENROUTER_API_KEY` |
| OpenAI Realtime | 实时语音 + 按需截图 | `OPENAI_API_KEY` |
| OpenRouter / Vercel AI Gateway | 调用兼容视觉与工具调用的模型 | `OPENROUTER_API_KEY` / `AI_GATEWAY_API_KEY` |
| Ollama / MonstarX Studio / MiniCPM / Whisper | 完全本地离线运行 | 本地安装对应服务并拉取模型 |

密钥可在应用设置中填写，也可通过环境变量提供：`DEEPSEEK_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`、`OPENROUTER_API_KEY`、`AI_GATEWAY_API_KEY`。切换连接方式后会自动关闭自动聆听，需要时可在设置中重新开启。

## 免费体验中继（可选，自托管）

10 分钟免费体验通过 Cloudflare Worker 中继转发 DeepSeek 请求，安装包内不会内置你的 `DEEPSEEK_API_KEY`。客户端默认端点为 `https://ruyi-app.pages.dev/api`，可通过环境变量 `RUYI_TRIAL_URL` 或在 **Settings → Connection** 试用面板的 **Free Trial Relay URL (Cloudflare Worker)** 中修改。

两种部署方式：

- **整站 + 中继（推荐）**：`website/` 包含静态官网与 `website/_worker.js`（同时提供 `/api/*` 试用中继）。按 [DEPLOY_WEBSITE.md](DEPLOY_WEBSITE.md) 使用 Cloudflare Pages 部署，并在 Pages 项目中配置 `DEEPSEEK_API_KEY` 密钥（可选绑定 `TRIAL_KV` KV 命名空间，未绑定时使用 Cache API 存储试用额度）。
- **独立中继 Worker**：按 [trial-worker/README.md](trial-worker/README.md) 部署 `trial-worker/`，创建 `TRIAL_KV` 并设置 `DEEPSEEK_API_KEY`。

## 构建与常用命令

```sh
npm run check       # 格式检查 + 离线测试
npm run smoke       # 隔离的图形冒烟测试（合成屏幕数据）
npm run pack        # 打包未压缩应用目录
npm run dist        # 构建当前平台安装包
```

- 仅构建 Intel macOS 安装包：`npx electron-builder --mac dmg zip --x64`
- 仅构建 Apple Silicon 安装包：`npx electron-builder --mac dmg zip --arm64`
- 构建产物命名格式为 `Ruyi-<version>-<os>-<arch>.<ext>`。

官网位于 `website/`，安装包生成后可上传至 GitHub Releases，并把 `website/index.html` 中的下载占位链接替换为实际 Release 地址（见 [DEPLOY_WEBSITE.md](DEPLOY_WEBSITE.md)）。

## 本地指令示例

不经过模型即可执行的常用指令：`打开浏览器`、`向下滚动`、`向上滚动`、`open calculator`、`click`、`type Hello`、`press primary+a`、`label 看这里`、`record 3` 等。更多说明见 [docs/commands.md](docs/commands.md)（部分文档仍沿用 Opensky 原始内容）。

## MCP 外部调用（Alma 等 Agent 接入）

Ruyi 启动后会在本地 `127.0.0.1` 暴露一个带随机 Bearer Token 认证的控制通道（发现信息保存在 `~/.ruyi/control.json`，权限 `0600`），并通过标准 MCP（stdio）入口 `app/mcp.js` 供外部 Agent 调用桌面操控能力。

### 暴露的 MCP 工具

- `ruyi_execute`：发送一条自然语言指令（中文/英文，如 `打开浏览器`、`点击右上角设置`），走与语音/文字指令栏相同的执行管线，等待任务完成后返回最终结果（`Outcome`）与步骤追踪（`Trace`）。
- `ruyi_status`：查看 Ruyi 是否在运行、当前是否忙碌、所选模型/连接方式（不返回任何密钥）及最近执行记录。
- `ruyi_stop`：立即停止当前正在执行的任务或语音会话。

### 在 Alma 中配置 `mcp.json`

先启动 Ruyi 桌面应用（`npm start` 或直接打开 `Ruyi.app`），然后在 Alma 的 `mcp.json` 中添加：

```json
{
  "mcpServers": {
    "ruyi": {
      "command": "node",
      "args": ["/path/to/ruyi-voice/app/mcp.js"]
    }
  }
}
```

也可以在仓库目录中通过 `npm run mcp` 直接启动 MCP stdio 服务进行测试（若 Ruyi 未运行，调用工具会返回明确的启动提示）。

### 手工验证步骤

1. 启动 Ruyi：`npm start`（确认 `~/.ruyi/control.json` 已生成）。
2. 在另一个终端通过 stdio 发送 MCP 请求验证：
   ```sh
   printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"ruyi_status","arguments":{}}}\n' | npm run --silent mcp
   ```
3. 发起一条本地指令测试：
   ```sh
   printf '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"ruyi_execute","arguments":{"command":"向下滚动"}}}\n' | npm run --silent mcp
   ```

## 目录结构

```text
app/             Electron 主进程、桌面驱动、模型适配与 UI
  deepseek.js    DeepSeek 视觉 + 语音 + 草稿/编排逻辑
  trial.js       10 分钟免费体验客户端状态与中继调用
  coordinates.js 屏幕坐标归一化与修复
website/         中英文官网静态页 + Cloudflare Pages 中继 Worker
trial-worker/    独立 Cloudflare Worker 试用中继
test/            Node 离线测试
packaging/       平台权限与打包配置
scripts/         构建、冒烟测试与资源脚本
docs/            使用文档（继承自 Opensky，部分内容待更新）
```

## 许可证与致谢

Ruyi（如意）基于 [Opensky](https://github.com/saadkamal/opensky) 构建，沿用 [MIT 协议](LICENSE)。原始版权声明与完整协议文本保留在仓库及每个安装包中，第三方组件声明见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。

Copyright © 2026 Saad Kamal and Opensky contributors；Ruyi adaptations by Ruyi contributors。
