# FlexSecure、GreyLock 与 LiveMemo 集成记录

## 合并顺序

| 次序 | 来源 | 提交 |
| --- | --- | --- |
| 起点 | `feature/terminal-guard` | `0465bae3` |
| 第一次合并 | `feature/process-knowledge` `85bcf772` | `0c67baf5` |
| 第二次合并 | `feature/conflict-guard` `dbc255ac` | `aa7e0e8b` |

集成分支为 `feature/integrated-demo`。两次合并都保留了各自的父提交。界面仍使用功能分支自带的文案。

### 第一次合并的冲突

| 目录 | 文件 | 处理方式 |
| --- | --- | --- |
| 根目录 | `.env.example`、`.gitignore`、`package.json` | 合并环境变量、忽略规则、依赖和测试命令。 |
| `apps/client/src/` | `App.tsx`、`components/AgentPanel.tsx`、`components/CollaborationPanel.tsx`、`hooks/useProjectRoute.ts`、`styles.css` | 保留审批与终端管控界面，加入知识卡片、知识入口与就地提示。项目路由继续使用每个标签页的成员身份。 |
| `apps/server/src/agent/` | `agentRunManager.ts`、`fakeAgentRuntime.ts`、`openCodeProcess.ts`、`openCodeRuntime.ts` | 保留 FlexSecure 工具审批、取消、快照及运行进度。接入 LiveMemo 任务前知识注入、MCP、工具事件采集及任务后处理。 |
| `apps/server/src/` | `config.ts`、`createApp.ts`、`eventLog.ts`、`projectRuntime.ts`、`projectRuntimeManager.ts`、`realtime.ts` | 合并启动和运行配置、路由、活动记录及实时消息。 |
| `apps/server/src/__tests__/` | `config.test.ts`、`openCodeIdle.test.ts` | 验证合并后的配置和 OpenCode 空闲回收行为。 |

### 第二次合并的冲突

| 目录 | 文件 | 处理方式 |
| --- | --- | --- |
| 根目录 | `.env.example`、`.gitignore`、`README.md`、`package.json`、`pnpm-lock.yaml` | 汇集环境变量、忽略规则和命令。用 `pnpm install` 生成锁文件。 |
| `apps/client/src/` | `App.tsx`、`agentTracePresentation.ts`、`api.ts`、`styles.css` | 注册 GreyLock 的接口与实时状态，保留 FlexSecure 审批、活动和 LiveMemo 知识界面。 |
| `apps/client/src/components/` | `AgentPanel.tsx`、`AgentRunProgress.tsx`、`AgentSettingsDialog.tsx`、`AgentWorkDetails.tsx`、`CollaborationPanel.tsx`、`EditorArea.tsx` | 保留独立的 Team、Chat、Agent、冲突和知识入口，合并审批卡片、任务进度、冲突冻结和知识提示。 |
| `apps/server/` | `package.json` | 合并应用依赖和命令。 |
| `apps/server/src/agent/` | `agentRunManager.ts`、`agentRunSelection.ts`、`agentRuntime.ts`、`agentScheduler.ts`、`agentSettingsStore.ts`、`agentWriteLedger.ts`、`chatAgentBridge.ts`、`fakeAgentRuntime.ts`、`openCodeProcess.ts`、`openCodeRuntime.ts`、`traceStore.ts` | 共用现有的任务调度、会话和文件写入记录。接入 GreyLock 写入判定、意图协商、撤回和任务结束检查。 |
| `apps/server/src/` | `collaborativeDocuments.ts`、`config.ts`、`createApp.ts`、`processEnv.ts`、`projectRuntime.ts`、`projectRuntimeManager.ts`、`realtime.ts`、`routes/agentRoutes.ts` | 合并配置、路由、项目状态与 WebSocket 事件。协作文档同时传递 GreyLock 的成员编辑与撤回来源，以及 LiveMemo 的作者和事件。 |
| `apps/server/src/__tests__/` | `agentProgress.test.ts`、`agentRunApi.integration.test.ts`、`agentRunSupport.test.ts`、`agentSettingsStore.test.ts`、`agentWriteLedger.test.ts`、`collaborativeDocuments.test.ts`、`config.test.ts`、`openCodeIdle.test.ts`、`openCodeQuestions.integration.test.ts`、`openCodeRuntime.integration.test.ts`、`processEnv.test.ts`、`traceStore.test.ts` | 合并任务、审批、记录、文件归属、配置和会话行为的断言。 |
| `packages/shared/src/` | `index.ts` | 合并任务、审批、知识与协作相关类型。 |
| `tests/` | `playwright.config.ts`、`e2e/agent-response-replay.spec.ts`、`e2e/agent-run.spec.ts`、`e2e/team-agent.spec.ts`、`e2e/theme.spec.ts` | 合并浏览器配置及界面断言。保留两份 OpenCode 历史记录回放，以及 Team Agent 的本地运行与外部模型验证入口。 |
| `scripts/` | `check-agent-interaction-recording.mjs`、`verify-agent-acceptance.mjs`、`verify-evidence-secrets.mjs` | 保留验收和资料检查命令。 |
| `docs/` | `foundation/agent-concurrency.md`、`foundation/agent-paid-check.md`、`foundation/agent-session-behavior.md`、`product/known-issues.md`、`research/2026-09-17/parallel-agent.md` | 采用 GreyLock 分支中的原文件。GreyLock 浏览器回放将本次运行生成的记录附在 Playwright 结果中。 |

LiveMemo 的 `experiments/knowledge/k7-threshold.ts` 将统计结果的三个字段显式声明，供 TypeScript 检查，保留计算方式和输出字段。GreyLock 回放测试从 Git 中已有的 D1-v3 压缩档读取 D1-v4 生成脚本直接复制的两份历史样例。

## 共用的 Agent 实现

- 任务调度使用第一次合并后的 `createAgentScheduler` 与 `selectRunnableAgentRun`。个人会话、Team Agent、工作区准备和并发容量已经通过这个入口协调。GreyLock 的意图登记、仲裁与取消事件接入同一任务生命周期。
- 文件变更使用 `createAgentWriteLedger` 和工作区快照。FlexSecure 的终端写入记录、LiveMemo 的作者标记与 GreyLock 的 T3 检查均依赖这份归属信息。GreyLock 将判定与撤回结果交回任务管理器，LiveMemo 读取最终文件变更。
- 任务开始时先计算并注入知识。工具权限请求先调用 FlexSecure，获准的文件写入通过 `createPermissionDispatcher` 进入 GreyLock。仲裁等待计入审批等待时间，任务取消时取消待处理权限。
- 保留 FlexSecure 已使用的 OpenCode MiniMax 配置，包括增量推理字段。GreyLock 的编辑权限和工具输入接入同一个 OpenCode 进程管理器。

## 启动论文演示

在仓库根目录运行以下命令。默认客户端地址为 `http://127.0.0.1:5173`。`SIMPLERCP_IMPORT_ROOTS` 允许导入 `demo/conflict-shop`，`SIMPLERCP_DATA_DIR` 保存独立的展示项目。

```sh
SIMPLERCP_LOAD_ENV=false \
SIMPLERCP_HOST=127.0.0.1 \
SIMPLERCP_TERMINAL_ENABLED=true \
SIMPLERCP_GUARD_MODE=full \
SIMPLERCP_GUARD_LLM_MODE=off \
CONFLICT_GUARD=rules \
KNOWLEDGE=full \
SIMPLERCP_FAKE_AGENT_RUNTIME=true \
SIMPLERCP_DATA_DIR="$PWD/.test-workspaces/integrated-demo" \
SIMPLERCP_IMPORT_ROOTS="$PWD/demo" \
pnpm dev
```

FlexSecure 使用规则与人工审批，GreyLock 使用规则模式，LiveMemo 开启采集与注入。该启动方式无需外部模型凭据。

## 验证结果

| 检查 | 第一次合并 | 第二次合并前 | 合并完成后 |
| --- | --- | --- | --- |
| `pnpm install`、`pnpm build` | 通过 | 通过 | 通过 |
| `pnpm test` | LiveMemo 162 项、服务端 285 项、客户端 10 项、演示 2 项通过。服务端按原有条件跳过 9 项。 | GreyLock 323 项、LiveMemo 162 项、服务端 491 项、客户端 10 项、演示 2 项通过。服务端按原有条件跳过 9 项。演示测试修正环境设置后单独复跑。 | 988 项通过，服务端按原有条件跳过 9 项。 |
| LiveMemo 单独开启 | 25 项通过 | 25 项通过 | 25 项通过 |
| FlexSecure 单独开启及共享终端关闭检查 | 7 项通过 | 7 项通过 | 7 项通过 |
| GreyLock 单独开启及相关 Agent 界面回归 | 第二次合并引入 | 32 项通过，按原有条件跳过 10 项 | 32 项通过，按原有条件跳过 10 项 |
| 三项功能同时开启 | 第二次合并后验证 | 集成浏览器测试通过 | 集成浏览器测试通过 |

`tests/e2e/integrated-demo.spec.ts` 在 `pnpm dev` 启动的服务上验证两个成员加入项目、终端允许与拦截、知识卡片显示，以及双人编辑相互依赖的代码时出现冲突卡片和冻结区域。健康接口报告 `terminal: true`、`conflictGuard: "rules"`、`knowledgeMode: "full"`，浏览器未记录页面异常。

## 尚待验证的范围

依赖外部模型凭据的验收用例延用原有的启用条件。论文演示使用本地 Agent 运行模式及 GreyLock 规则模式。

开发服务初次启动时报告 Yjs 重复加载警告，浏览器协作测试仍通过。Vite 构建报告部分打包文件超过默认大小阈值，类型检查和构建通过。

## 同步合并

| 远端来源 | 纳入的提交 | 合并提交 |
| --- | --- | --- |
| `origin/feature/terminal-guard` | `2628c4cb`、`459119b5`、`1506fd28` | `872eebaa` |
| `origin/feature/process-knowledge` | `fdb49055`、`efdefe20`、`b299dcb2` | `47b721bd` |
| `origin/feature/conflict-guard` | `7996ea7a` | `10d35865` |

| 冲突文件 | FlexSecure 同步 | LiveMemo 同步 | GreyLock 同步 |
| --- | --- | --- | --- |
| `apps/client/src/agentTracePresentation.ts` | 采用中文模型错误提示，保留 HTTP 状态和错误详情。 | 保留错误详情的分行显示。 | 加入写入批准、拒绝和任务结束复检的中文轨迹，保留取消及打断记录。 |
| `apps/client/src/components/AgentPanel.tsx` | 合并 OpenCode 状态、等待名额和键盘提示。 | 保留运行任务列表与知识预览。 | 保留会话切换、任务状态和冲突判定，统一使用“智能体”。 |
| `apps/client/src/components/CollaborationPanel.tsx` | 保留未读角标、分角色审批与文件归属，合入审批人及命令结局记录。 | 保留审批及冲突入口，与知识卡片和团队任务知识摘要共存。 | 保留冲突预防标签页、待处理数量，以及任务卡的文件归属和知识摘要。 |
| `apps/client/src/components/JoinProject.tsx` | 无冲突 | 保留中文角色选择及负责人授权提示。 | 延续角色选择和已有参与者的加入流程。 |
| `apps/client/src/components/TerminalPanel.tsx` | 采用中文连接状态，保留状态标记。 | 保留终端控制权及负责人重启限制。 | 共用中文连接状态，保留管控栏及审批结果。 |
| `apps/server/src/realtime.ts` | 同时注册终端审批记录与 GreyLock 意图面板连接，保留命令完成事件。 | 无冲突 | 无冲突 |
| `tests/e2e/collaboration.spec.ts` | 保留双人协作与终端审批用例，更新角色及终端文案。 | 保留活动记录中的命令完成断言。 | 保留审批人、退出码及中文活动记录的断言。 |
| `tests/e2e/projects.spec.ts` | 无冲突 | 保留活跃成员的加入操作。 | 保留加入后删除项目的用例，同步删除提示。 |
| `tests/e2e/team-agent.spec.ts` | 保留本地与外部模型分支、任务打断和并发排队的断言。 | 保留双成员打断、会话选择和排队断言。 | 同步中文状态与系统消息，保留任务轨迹和文件归属断言。 |
| `tests/e2e/theme.spec.ts` | 无冲突 | 保留刷新后重新加入的操作。 | 验证中文主题操作及重新加入后保存的主题。 |
| `tests/playwright.config.ts` | 使用 Bash 验证真实终端命令退出码，保留知识模式、OpenCode 端口和运行服务开关。 | 无冲突 | 无冲突 |

终端审批保留负责人命令的输出过滤例外，并在终端和活动面板显示审批人与退出状态。LiveMemo 展示可读的捕获证据，重排将卡片中具名函数视为示例。智能体任务仍依次经过知识注入、FlexSecure 权限判定、GreyLock 写入检查。

`pnpm install` 和 `pnpm build` 通过。`pnpm test` 通过 989 项，其中 GreyLock 323 项、LiveMemo 162 项、服务端 492 项、客户端 10 项、演示 2 项。服务端另有 9 项按原条件跳过。

| 浏览器验证 | 通过 | 按原条件跳过 |
| --- | ---: | ---: |
| FlexSecure 单独开启及中文界面回归 | 15 | 2 |
| 共享终端关闭 | 1 | 0 |
| LiveMemo 单独开启 | 25 | 0 |
| GreyLock 单独开启及相关智能体界面 | 39 | 10 |
| 三项功能同时开启 | 1 | 0 |

GreyLock 的 39 项通过包含两项更新中文文案断言后的复跑结果。

按“启动论文演示”中的命令启动 `pnpm dev`，使用 `SIMPLERCP_E2E_USE_RUNNING_SERVER=true` 运行 `tests/e2e/integrated-demo.spec.ts`。浏览器验证了中文界面、成员加入项目、共享终端允许执行与拦截、双人编辑触发的冲突卡片及冻结，以及知识卡片显示。服务启动和浏览器页面均未记录异常。

外部模型验收仍按原有启用条件跳过。Vite 构建仍提示部分打包文件超过 500 kB，部分单项浏览器测试关闭连接时出现 WebSocket 代理提示。
