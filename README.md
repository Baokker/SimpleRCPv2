# SimpleRCPv2

SimpleRCPv2 是一个以服务端项目目录为代码来源的实时协同编程系统。用户在浏览器中选择项目，进入协作工作区，共同查看和编辑文件、聊天、观察成员状态并使用共享终端。

项目把代码、编辑器、终端、协作信息和 Coding Agent 放在同一个页面中。Agent 使用同一份服务端代码，任务状态、输出、文件变化和 trace 会显示在工作区中。

每位成员可以创建自己的 Agent 会话，阅读实时回复、推理与工具操作。项目默认同时执行三个不同会话的任务；向同一个会话发送新要求时会中断当前任务，按照新要求继续。

![](assets/2026-09-19-22-14-11.png)

## 当前功能

- 项目首页：打开或删除已登记项目、创建空白项目、导入服务端已有目录、导入 ZIP。
- 默认 Demo：首次启动时自动复制 `demo/workspace` 并登记为 Demo 项目。
- 服务端元数据保存：项目记录位于 `.simplercp-data/projects/`，工作区默认位于 `.simplercp-data/workspaces/`，也可以通过环境变量指定其他绝对路径。
- 文件管理：按需读取文件树，支持创建、重命名和删除文件与目录。
- 代码编辑：使用 Monaco Editor 和 Yjs 同步多人文本编辑、光标和选区，并显示保存与同步状态。
- 实时协作：显示成员、当前文件、聊天消息和 Activity；聊天与 Activity 保存在服务端，文件编辑记录包含变化行号与增删行数。
- 成员身份：服务端分配 `memberId`，客户端在 `sessionStorage` 保存当前标签页身份，在 `localStorage` 保存最近选择；刷新当前标签页会恢复身份，不同标签页可以选择不同成员。
- 共享终端：使用 `node-pty` 在当前项目目录中运行 shell，命令提交经过 Guard 判定，交互程序使用限时交互控制。
- 外部变化同步：监听终端或其他程序产生的文件变化，并更新文件树和已经打开的协作文档。
- 错误恢复：协作连接与终端连接会自动重连，离线后可以手动重试；项目被删除后返回项目首页。
- 工作区控制：文件操作使用应用内确认窗口，Terminal 与 Collaboration 面板可以从状态栏显示或隐藏。
- 日间模式与夜间模式：主题选择保存在当前浏览器中。
- Agent 设置：首页可以查看 OpenCode 状态、版本与 Provider，设置 Model，并启用或停用 Agent。这个分支默认使用 MiniMax。
- My Agent：个人会话仅属主可见，支持创建、删除、保存输入草稿、停止与新要求中断。中文输入法确认文字不会发送任务。
- Chat Agent：提及 `@agent` 发起团队任务，项目成员共同查看进度，可以停止任务或再次提及该 Agent 修改要求。
- Agent 问题回答：显示 OpenCode 提供的问题与选项，任务发起者回答或跳过后继续执行，等待回答期间暂停任务超时计时。
- Agent 工作详情：显示流式推理与工具操作、任务状态、工具耗时、文件变化和 token 用量。失败任务显示原因，可重试的错误提供重试按钮。
- Agent trace：OpenCode SSE、状态、文件变化和并发修改提示按 JSONL 保存，可以在页面查看并下载。

My Agent 与 Chat Agent 的操作步骤见 [Agent 人工验收](docs/foundation/agent-main-acceptance.md)，知识功能见 [知识模块人工验收](docs/knowledge/manual-acceptance.md)。本分支的同步内容和测试记录见 [主分支功能同步验收](docs/knowledge/main-sync-20261009.md)。

## 配置与使用

环境要求：

- Node.js 20 或更高版本
- pnpm 9

1. 下载代码并安装依赖：

```bash
git clone https://github.com/Baokker/SimpleRCPv2.git
cd SimpleRCPv2
pnpm install
```

2. 从模板创建 `.env`：

```bash
cp .env.example .env
```

3. 在 `.env` 中填写 DeepSeek 配置。`DEEPSEEK_API_KEY` 是执行 Agent 任务所需的服务端密钥：

```dotenv
DEEPSEEK_API_KEY=your_deepseek_api_key
DEEPSEEK_BASE_URL=https://api.deepseek.com/v1
DEEPSEEK_MODEL=deepseek-flash
```

`.env` 已经加入 `.gitignore`，不会进入 Git 提交。OpenCode command 和 TypeScript SDK 会随项目依赖一起安装，无需单独安装 OpenCode。

共享终端默认启用。无需共享终端时，可以在 `.env` 中关闭：

```dotenv
SIMPLERCP_TERMINAL_ENABLED=false
```

关闭后，工作区不会显示终端区域和终端按钮，服务端不会创建 PTY，并会拒绝 `/terminal` WebSocket 连接。

4. 在仓库根目录启动客户端和服务端：

```bash
pnpm dev
```

5. 打开 `http://127.0.0.1:5173`。项目列表会显示内置 Demo，也可以创建空白项目、导入 ZIP，或者导入服务端已有目录。
6. 打开项目，填写显示名和可选的 Role 后进入工作区。Role 仅作为显示标签，所有成员能力相同。
7. 在工作区中编辑文件、聊天、使用共享终端，或者在 `Agent` 页签向 OpenCode 提交任务。

默认地址为：

- 浏览器：`http://127.0.0.1:5173`
- 服务端：`http://127.0.0.1:4000`

启动命令无需填写 Workspace 参数。首次启动会创建 `.simplercp-data/`，并把仓库中的 `demo/workspace/` 复制到工作区目录。浏览器项目列表中会直接显示 Demo。

Demo 只使用 Node.js 内置功能。进入 Demo 后可以在共享终端运行：

```bash
npm start
npm test
```

`DEEPSEEK_API_KEY` 留空时，文件协作、Chat 和共享终端仍可使用，Agent 页面会提示缺少 API Key。已经完成依赖安装与 `.env` 配置后，后续启动只需要运行 `pnpm dev`。

## 项目结构

```text
README.md
package.json
pnpm-workspace.yaml
tsconfig.base.json

apps/
  client/
    src/
    index.html
    package.json
    vite.config.ts
  server/
    src/
      agent/
      auth/
      routes/
      __tests__/
    package.json
    vitest.config.ts

packages/
  knowledge/
    src/
    test/
    bench/
    package.json
  shared/
    src/
    package.json

demo/
  workspace/

docs/
  foundation/
  product/
  research/
  deployment.md
  README.md

scripts/
  start-demo.mjs

tests/
  e2e/
  fixtures/
  playwright.config.ts
```

主要目录职责：

- `apps/client/`：React 浏览器客户端，包含项目首页、协作工作区、Monaco Editor、Yjs 客户端和共享终端界面。
- `apps/server/`：Express 与 WebSocket 服务，负责项目注册、代码保存、Room、Yjs 文档、终端、文件监听和 OpenCode 进程。
- `apps/server/src/agent/`：Agent 设置、OpenCode runtime、任务队列、工作区变化与 trace 存储。
- `packages/shared/`：客户端与服务端共同使用的项目、协作、Agent 和 WebSocket TypeScript 类型。
- `packages/knowledge/`：过程性知识卡片 schema、迁移、锚点、抽取、检索、注入和确定性实验。
- `demo/workspace/`：首次启动时导入的数据示例项目。
- `docs/product/`：基线需求、开发计划、已知问题和后续改进方向。
- `docs/research/`：Agent runtime、文档同步和并行 Agent 等调研记录。
- `scripts/`：仓库启动辅助命令。
- `tests/e2e/`：项目流程、多人协作、主题和正式 Agent 运行的 Playwright 测试。
- `tests/fixtures/`：自动化测试使用的项目文件。

## 项目数据

默认数据目录为仓库根目录下的 `.simplercp-data/`：

- `registry.json`：项目登记表。
- `instance/`：迁移标记。
- `workspaces/<projectId>/`：项目代码。
- `projects/<projectId>/`：`project.json`、`members.json`、`chat.json`、`activity.json`、`agent-sessions/<sessionId>/session.json`、`agent-runs/<runId>/run.json` 与 `trace.jsonl`。
- `agent/settings.json`：全局 Agent 设置。

`.simplercp-data/` 已经加入仓库的 `.gitignore`。`workspaces/<projectId>/` 是浏览器、共享终端和 Agent 共同访问的代码目录；`projects/<projectId>/` 保存项目元数据、成员、聊天、活动、session、run 和 trace。

`members.json` 保存成员身份与 Role，`chat.json` 保存聊天，`activity.json` 保存文件操作、文件编辑、终端输入次数、聊天归属和 Agent 状态摘要。Server 重新启动后会继续读取这些内容。`agent/settings.json` 保存非敏感 Agent 设置，API Key 只从服务端环境变量读取。

进入项目时输入显示名与可选 Role。Agent session 与 `memberId` 关联。成员 ID 按项目保存在 `localStorage`；清除浏览器存储后重新加入会创建新成员，服务端的历史记录继续保留。

导入服务端已有目录时，SimpleRCPv2 会把内容复制到新的 `workspaces/<projectId>/`，原目录保持不变。导入 ZIP 和已有目录时会过滤 `.git`、`node_modules`、`__MACOSX` 和 `.DS_Store`。这些路径也不会出现在浏览器文件树和文件接口中。

从项目首页删除项目会停止该项目的运行资源，并删除项目元数据、工作区与 Registry 记录。导入项目的原目录不受影响。内置 Demo 始终保留。

可以指定其他数据目录，路径必须为绝对路径：

```bash
SIMPLERCP_DATA_DIR="/srv/simplercp-data" pnpm dev
```

部署时应当把该目录放在持久化存储中，并纳入备份范围。

## 配置

服务端启动时读取仓库根目录 `.env`。该文件已被 `.gitignore` 忽略，可以从 `.env.example` 开始填写。命令行环境变量的优先级高于 `.env`。

Agent 使用项目依赖中的 OpenCode `1.18.31` 和 `@opencode-ai/sdk` `1.18.31`，本分支的 Provider 默认为 MiniMax。OpenCode 由服务端启动并监听 `127.0.0.1`，API Key 保存在服务端，浏览器无法直接访问 OpenCode 端口。

- `SIMPLERCP_DATA_DIR`：项目数据目录，默认值为仓库根目录下的 `.simplercp-data/`，设置值必须为绝对路径。
- `SIMPLERCP_WORKSPACES_DIR`：工作区根目录，默认值为数据目录下的 `workspaces/`。
- `SIMPLERCP_IMPORT_ROOTS`：可选的目录导入根目录，使用逗号分隔；设置后检查 realpath，未设置时允许导入服务端目录。
- `SIMPLERCP_TERMINAL_HOME`：可选的终端专用 HOME。
- `SIMPLERCP_TERMINAL_ENV_ALLOW`：终端额外环境变量名，使用逗号分隔；名称包含 KEY、TOKEN、SECRET、PASSWORD、COOKIE 的变量始终被过滤。
- `SIMPLERCP_AGENT_ENV_ALLOW`：OpenCode 额外环境变量名，使用逗号分隔。
- `SIMPLERCP_HOST`：服务端监听地址，默认值为 `127.0.0.1`。
- `SIMPLERCP_PUBLIC_URL`：用户访问的浏览器地址，默认值为 `http://127.0.0.1:5173`。
- `SIMPLERCP_SHELL`：共享终端使用的 shell 路径，默认读取当前进程的 `SHELL`，随后使用 `/bin/sh`。
- `SIMPLERCP_TERMINAL_ENABLED`：是否启用共享终端，默认值为 `true`；设置为 `false` 后关闭终端页面和服务端 PTY。
- `SIMPLERCP_GUARD_LLM_MODE`：项目 Guard 的默认模型模式，可选 `off`、`suggest`、`auto`，默认使用 `suggest`；项目 owner 也可以在共享终端底部选择器中修改后续请求的模式。
- `PORT`：服务端端口，默认值为 `4000`。
- `VITE_SIMPLERCP_CLIENT_HOST`：开发客户端监听地址，默认值为 `127.0.0.1`。
- `VITE_SIMPLERCP_CLIENT_PORT`：开发客户端端口，默认值为 `5173`。
- `VITE_SIMPLERCP_API_ORIGIN`：开发客户端代理连接的服务端地址，默认值为 `http://127.0.0.1:4000`。
- `AGENT_LLM_PROVIDER`：Agent 模型提供方，可选 `minimax`、`deepseek`，本分支默认 `minimax`。
- `DEEPSEEK_API_KEY`：选择 DeepSeek 时使用的 API Key。
- `DEEPSEEK_BASE_URL`：OpenAI-compatible API 地址，默认值为 `https://api.deepseek.com/v1`。
- `DEEPSEEK_MODEL`：选择 DeepSeek 时使用的 Model，默认值为 `deepseek-flash`。
- `KNOWLEDGE`：过程性知识功能模式，可选 `off`、`capture`、`inject`、`full`，默认值为 `off`；分别对应关闭、捕获、Agent 注入和全部知识功能。
- `KNOWLEDGE_LLM_PROVIDER`：服务端知识模型，可选 `minimax`、`deepseek`；存在 `MINIMAX_API_KEY` 时默认使用 MiniMax。
- `MINIMAX_API_KEY`：选择 MiniMax 的 Agent 和服务端知识模块使用的 API Key。
- `MINIMAX_BASE_URL`：MiniMax OpenAI-compatible API 地址，默认值为 `https://api.minimaxi.com/v1`。
- `MINIMAX_MODEL`：服务端知识模型名称，默认值为 `MiniMax-M3`。
- `AGENT_MINIMAX_MODEL`：可选的 Agent 专用 MiniMax 模型名称，未设置时使用 `MINIMAX_MODEL`。
- `SIMPLERCP_OPENCODE_PORT`：OpenCode 回环端口，默认值为 `4096`。
- `SIMPLERCP_AGENT_RUN_TIMEOUT_MS`：单个任务最长运行时间，默认值为 `600000`。
- `SIMPLERCP_AGENT_MAX_CONCURRENT_RUNS`：同一项目同时执行的任务数量，默认值为 `3`。
- `SIMPLERCP_AGENT_WAITING_MS` / `SIMPLERCP_AGENT_STALLED_MS`：等待与停滞提示时间，默认值分别为 `20000` 和 `60000`。

启动以后，可以在项目首页查看 OpenCode 状态、版本和 Model。同一成员会话复用 OpenCode session。活动任务存在时，模型变更等待当前任务完成后生效，Enabled 设置保持不变。

## 内网访问

下列命令用于开发环境的远程访问，可以同时配置服务端和客户端的监听地址：

```bash
SIMPLERCP_HOST="0.0.0.0" \
SIMPLERCP_PUBLIC_URL="http://192.168.1.10:5173" \
VITE_SIMPLERCP_CLIENT_HOST="0.0.0.0" \
VITE_SIMPLERCP_API_ORIGIN="http://127.0.0.1:4000" \
pnpm dev
```

内网部署可以由同一个域名提供页面和接口。反向代理需要转发普通 HTTP 路径 `/api`，并为 `/ws` 和 `/yjs` 开启 WebSocket 转发；启用共享终端时还需要转发 `/terminal`。页面使用 HTTPS 时，浏览器会自动使用 WSS。

无需共享终端时，可以设置 `SIMPLERCP_TERMINAL_ENABLED=false`。

当前版本不做鉴权，知道 `memberId` 即可冒充成员，项目管理和全局设置也开放。平台只适合受信的内部环境，不应部署到公网。终端与 Agent 可以运行 shell 命令并通过绝对路径访问服务端用户能读取的文件。相关限制见 [已知问题](./docs/product/known-issues.md) 与 [部署说明](./docs/deployment.md)。

仓库当前提供 Vite 开发服务和构建命令，没有提供生产环境进程管理与静态文件服务。正式部署需要由部署环境提供静态文件服务、Node.js 服务进程和反向代理。

## 测试与构建

运行服务端测试、Demo 测试和启动测试：

```bash
pnpm test
```

付费集成测试需要显式设置 `SIMPLERCP_LIVE_AGENT_TESTS=1` 并配置 `.env`。普通测试不会自动调用付费模型。真实浏览器交互检查命令见 [Agent 并发运行](docs/foundation/agent-concurrency.md)。

首次运行浏览器自动化测试时安装 Playwright 浏览器：

```bash
pnpm exec playwright install
```

Linux 环境需要同时安装系统依赖时运行 `pnpm exec playwright install --with-deps`。随后运行：

```bash
pnpm test:e2e
```

单独验证共享终端关闭后的页面行为：

```bash
pnpm test:e2e:terminal-disabled
```

浏览器付费 Agent 用例同样需要显式启用 `SIMPLERCP_LIVE_AGENT_TESTS=1`。

运行 TypeScript 检查并构建客户端与服务端：

```bash
pnpm build
```

单独运行过程性知识包的测试和确定性实验：

```bash
pnpm --filter @simplercp/knowledge test
pnpm --filter @simplercp/knowledge bench:deterministic
```

## 相关文档

- [文档索引](./docs/README.md)：全部产品与调研文档入口。
- [基线需求](./docs/product/2026-09-17-baseline.md)：完整产品流程、功能范围和验收条件。
- [开发计划](./docs/product/2026-09-17-development-plan.md)：模块职责、开发顺序和测试范围。
- [已知问题](./docs/product/known-issues.md)：成员、终端和 Agent 同时修改文件等当前限制。
- [Guard 功能验证教程](./docs/guard/verification-guide.md)：启动配置、共享终端、角色权限、审批、快照、Agent 和 LLM 验证步骤。
- [改进方向](./docs/product/improvement-roadmap.md)：并行 Agent、任务目录、运行恢复和 trace 分析方向。
- [Agent runtime 调研](./docs/research/2026-09-17/agent-runtime.md)：OpenCode、DeepSeek、session 和 trace 调研。
- [文档同步调研](./docs/research/2026-09-17/document-sync.md)：磁盘、Yjs、终端和 Agent 同时修改文件时的同步处理。
- [Agent 并行执行调研](./docs/research/2026-09-17/parallel-agent.md)：多 session、独立工作目录和并行处理方式。
- [协作记录保存调研](./docs/research/2026-09-21/collaboration-history-persistence.md)：Activity、Agent 会话、身份归属与服务重新启动后的数据边界。

当前基线的后续改进集中在 Agent 写入的三方合并、同一项目并行任务、运行隔离和更完整的 trace 分析，详情见[改进方向](./docs/product/improvement-roadmap.md)。
## 共享终端 Guard

共享终端默认使用命令模式。命令会按成员角色和路径分区判定，必要时进入在线 owner 审批队列。owner 可以授予十分钟交互控制以运行需要持续输入的程序。OpenCode Agent 的 `bash`、`edit`、`read` 和 `webfetch` 请求经过同一策略服务，批准只回复 `once`。

Guard 运行模式由 `SIMPLERCP_GUARD_MODE` 设置为 `full`、`human-only` 或 `off`。项目策略和审计文件位于项目元数据目录，审计文件名为 `guard-audit.jsonl`。
