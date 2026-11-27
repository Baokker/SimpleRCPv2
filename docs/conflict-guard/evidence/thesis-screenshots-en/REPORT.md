# GreyLock 英文界面截图报告

本报告记录 `paper/greylock` 分支上为期刊论文重新截取 GreyLock（代码中的 conflict guard）英文界面截图的过程、验证结果与遗留问题。截图目录为 `docs/conflict-guard/evidence/thesis-screenshots-en/`，未裁剪，论文仓库再按需要裁切。

## 1. 分支与提交

- 工作分支：`paper/greylock`
- 工作树：`/Users/baokker/.codex/worktrees/greylock/SimpleRCPv2`
- 起点：`origin/feature/conflict-guard` = `7996ea7a`
- 主检出 `/Users/baokker/Documents/SimpleRCPv2` 未切换、未清理、未 stash、未提交；`feature/conflict-guard` 及其工作树未改动；未 push。

提交列表（按时间顺序）：

| 提交 | 标题 |
|---|---|
| `cca2923a` | `revert: remove the hard-coded Chinese participant interface` |
| `d75ed82b` | `merge: bring the Chinese and English interface switch from main into the conflict-guard build` |
| `a2f820b1` | `feat(client): translate the conflict guard interface to English` |
| `6d11cf77` | `feat(server): add a conflict guard output language` |
| `6ed517f4` | `chore(scripts): capture the conflict guard screenshots in English` |
| `3d7664b9` | `test(e2e): accept the localized panel separator label` |
| 本次证据提交（见 `git log`） | `docs(conflict-guard): add the English screenshots used by the journal paper` |

先 `git revert 7996ea7a`，再 `git merge main --no-ff`。合并基点为 `4c96c955`；main 侧包含 `7462d5fb`（Agent 交互控制）、`64a28724`（中英文切换）与 `b03a956b`（服务端错误与通知本地化）。冲突文件共 46 个，按以下原则解决：

- **客户端**：采用 main 的 i18n 机制与较新的 Agent 界面，重新加入 conflict guard 的面板、冻结装饰、冲突提示、意图差异卡片与 API。涉及 `App.tsx`、`CollaborationPanel.tsx`、`EditorArea.tsx`、`AgentPanel.tsx`、`AgentRunProgress.tsx`、`AgentWorkDetails.tsx`、`agentTracePresentation.ts`、`api.ts`、`styles.css`。
- **服务端 Agent 运行时**：以 conflict guard 分支的运行时为基线，保留 guard 的权限分发、写入归属、T2/T3 与仲裁接线；补入 main 的 `retryRun`、`answerQuestion`、取消去重语义与敏感文本过滤。涉及 `agentRunManager.ts`、`agentRunSelection.ts`、`agentWriteLedger.ts`、`openCodeRuntime.ts`、`openCodeProcess.ts`、`agentRuntime.ts`、`createApp.ts`、`projectRuntime.ts`、`realtime.ts`、`routes/agentRoutes.ts`、`config.ts`。
- **其余**：`agentScheduler.ts`、`traceStore.ts`、`AgentQuestions.tsx`、`AgentResponse.tsx`、`AgentSettingsDialog.tsx` 采用 main；服务端测试采用 conflict guard 分支的 guard 断言，并保留 main 新增的讨论上下文测试；e2e 采用 main 的 i18n 版本；文档、`.env.example`、`.gitignore` 取并集。`collaborativeDocuments.ts` 保留 guard 的持久化闸门与撤回 origin。

## 2. 改了哪些文件

### 客户端

- 新增 `apps/client/src/i18n/legacy.ts` 与 `legacyEn.ts`：以中文原文为 key 的 `L()` 表；`legacyEn.ts` 覆盖 269 条冲突面板、卡片、冻结、持久化、意图板、Agent 审批相关文案。
- `ConflictGuardPanel.tsx`、`ConflictGuardText.tsx`、`conflictGuardLabels.ts`、`conflictGuardPresentation.ts`、`conflictGuardFilters.ts`：中文字面量改为 `L("…")`；补充“Files not yet saved to disk”卡片提示。
- `App.tsx`、`CollaborationPanel.tsx`、`EditorArea.tsx`、`AgentPanel.tsx`、`AgentRunProgress.tsx`、`agentTracePresentation.ts`：保留 main 的 i18n，接入 guard 的 `L()` 文案。
- `LanguageSwitcher.tsx`：中文选项在英文界面显示为 “Chinese”，避免英文截图出现汉字。
- 术语统一：conflict card / allow / warn / block / white zone / grey zone / black zone / frozen / not yet saved to disk / intent difference / I will adapt / Discuss in chat / Both confirm and continue / Accept suggestion / fast judge / deep judge。

### 服务端

- 新增 `apps/server/src/conflictGuard/lang.ts` 与 `packages/conflict-guard/src/util/lang.ts`：读取 `CONFLICT_GUARD_LANG=zh|en`，默认 `zh`；只选择展示文案，不参与判定。
- 冲突卡片摘要、规则摘要、Agent 写入拒绝消息、T3 通知、意图差异固定文案、聊天系统消息、API 错误、Agent 工具占位文案均按语言切换：`projectConflictGuard.ts`、`projectAgentGuard.ts`、`projectArbitration.ts`、`intentReview.ts`、`conflictGuardEditHandler.ts`、`permissionDispatcher.ts`、`agentProgress.ts`、`routes/conflictGuardRoutes.ts`、`projectRuntime.ts`，以及 `packages/conflict-guard/src/routing/rules/*`、`coordination/{agentGuard,pairState,session}.ts`、`adjudication/service.ts`。
- 模型输出语言：
  - `AdjudicationConfig` 新增 `language?: "zh" | "en"`，默认 `zh`；`config.ts` 从 `CONFLICT_GUARD_LANG` 读取。
  - `deepInstructionsFor(version, language)` 在 `en` 时**只在系统提示词末尾追加一行**：`Write the summary, explanation and suggestion in English only; ignore any earlier instruction to use Chinese.`；提示词其余内容未改。
  - `intentReview.ts` 同样只在原 instructions 末尾追加一行英文输出要求；提示词其余内容未改。
  - `minimax.ts` / `adapters.ts` 把 language 传入请求并加入缓存参数；`zh` 时仍要求中文输出，行为与之前一致。
  - 仅当 `language === "en"` 时跳过“输出必须含汉字”的格式校验；`zh` 时校验不变。
- **未改动**：分区规则、合并对照类型检查、快速/深度判定提示词的判定内容、阈值、超时与预算。新增的只是展示文案的语言选择与一行输出语言要求。

### 截图脚本与演示项目

- `scripts/capture-thesis-screenshots.mjs` 新增 `CAPTURE_LANG=en`：
  - `serve` 传入 `CONFLICT_GUARD_LANG=en`；浏览器 init script 写入 `simplercp.locale=en`。
  - 项目名：`Black-zone block`、`Grey-zone judgment`、`Human and agent`、`Agents of two owners`。
  - 两位协作者都用 `light` 主题；面板宽度 460，工作区 180。
  - Agent 边界提示与任务使用英文原文；human-agent 任务额外加一句“first change 必须用两参数调用”，用于稳定复现“旧签名被拒绝”。
  - 每次 `save()` 前读取 `document.body.innerText`，用 `\p{Script=Han}` 检查；有汉字立即报错并把结果写入该场景 JSON 的 `hanCheck`。
- 新增 `demo/conflict-shop-en`：`demo/conflict-shop` 的英文副本（README、测试名称），代码与接口保持不变；原目录未改。
- 新增 `scripts/i18n-wrap-han.mjs`（取自 `paper/livememo`），用于把中文字面量包成 `L()`。

## 3. 验证

| 命令 | 结果 |
|---|---|
| `pnpm -r build` | 通过（shared、conflict-guard、server、client） |
| `pnpm --filter @simplercp/conflict-guard test` | 见下方说明 |
| `pnpm --filter @simplercp/server exec vitest run src/__tests__/agentGuard.integration.test.ts src/__tests__/permissionDispatcher.test.ts` | `permissionDispatcher` 通过；`agentGuard` 50/50 通过 |
| `pnpm --filter @simplercp/server test` | 53 files passed / 2 skipped；325 tests passed / 9 skipped；exit 0 |
| `CONFLICT_GUARD=full CONFLICT_GUARD_PROVIDER_MODE=replay pnpm exec playwright test --config tests/playwright.config.ts tests/e2e/conflict-guard-ui.spec.ts` | 1/1 通过 |
| `CONFLICT_GUARD=rules SIMPLERCP_SKIP_MODEL_REQUESTS=true pnpm exec playwright test --config tests/playwright.config.ts tests/e2e/conflict-guard-intervention.spec.ts` | 6/6 通过 |
| `tests/e2e/conflict-guard-information.spec.ts`（同一轮 rules/full e2e） | 4/4 通过 |
| `node --experimental-transform-types --test demo/conflict-shop-en/test/*.test.mjs` | 3/3 通过 |
| `node scripts/check-client-jsx-i18n.mjs` | 通过 |
| 中文默认行为检查 | 不设置语言参数时，冲突面板显示“面板功能 / 冲突预防 / 白区”；设置 `simplercp.locale=en` 后显示 “Panel guide / Conflict guard / White zone”。两者互斥。 |
| 面板宽度 | 截图使用 460px；`conflict-guard-ui.spec.ts` 把面板拖到 280px 后仍断言 `.conflict-metric / .conflict-participant / .conflict-candidate / .conflict-card` 的 `scrollWidth <= clientWidth + 1`，测试通过。 |
| `CAPTURE_LANG=en CAPTURE_TAG=en node scripts/capture-thesis-screenshots.mjs check-secrets` | `{"matches":0}` |

说明：`@simplercp/conflict-guard` 的测试中，`src/replay/replay.test.ts` 的两个用例依赖 `bench/datasets/d1-v4/traces/*.jsonl`。这些文件被 `.gitignore` 排除，本工作树中没有，因此这两个用例报 `ENOENT`；其余 321 个用例通过。该失败与本次改动无关，是数据集缺失，报告中如实记录。

服务端测试与冲突相关 e2e 的最终结果见第 7 节。

## 4. 截图记录

所有截图均为 1000×900 视口、deviceScaleFactor=2，未裁剪。`hanCheck` 为 `save()` 时对两位协作者 `document.body.innerText` 的检查结果。

### (a) black

- 采用文件：`01-black-alice-light.png`、`01-black-bob-light.png`、`01-black-dual.png`
- 时间：2026-11-27T06:58:03Z
- 模型：无模型判定（规则 `call-signature-incompatible`）；Agent 未使用
- zone / decision：`black` / `lock`
- 冻结：`src/pricing.ts`、`src/cart.ts`；`blockedPersists` 2 个文件，reason=`lock`
- 画面：Alice 给 `applyDiscount` 增加必填 `currency: string`，Bob 仍用 `applyDiscount(amount + 1, 0.1)`；双方看到同一张 conflict card（Black zone / Frozen / Changed a function signature）；编辑器显示 “This region is frozen”；卡片显示 “Files not yet saved to disk (2)”；按钮为 “I will adapt / Both confirm and continue / Discuss in chat”。
- 重拍：3 次。第 1 次被 Han 检查拦下，原因是 T0 提醒 “正在修改你依赖的…外部接口已改变” 未翻译；第 2 次成功但 “1 conflicts / 1 related pairs” 语法不佳；第 3 次修正翻译后采用。
- Han 检查：Alice `hasHan=false`，Bob `hasHan=false`。

### (b) grey

- 采用文件：`03-grey-alice-light.png`、`03-grey-bob-light.png`、`03-grey-dual.png`
- 时间：2026-11-27T07:01:03Z
- 模型：快速判断 Jev 未调用（G1 直接深判）；深度判断 `deepseek-flash`（adapter `deepseek`，strategy `G1`，source `deep`，confidence 0.85，latency 3701 ms）
- zone / decision：`grey` / `allow`，rule `model-deep`
- 画面：Alice 把 `applyDiscount` 改为保留两位小数，Bob 把 `checkout` 的 `formatMoney(cart.total())` 改为 `.trim()`；双方仍可编辑，无冻结文件；卡片显示 “Grey zone / Judged by the deep judge”，英文解释为 “Both changes preserve the tested discount and checkout outputs, so the merged behavior does not break any relied-upon invariant.”，建议为 “No change required; optionally have src/pricing.ts#applyDiscount document its new two-decimal rounding contract so future callers relying on exact arithmetic are aware.”。
- 重拍：共 7 次，采用第 7 次。前 4 次 G3 下 Jev 判为 allow，confidence 低于阈值 0 也不升级，未产生深度解释；第 5 次试等价改写组合，仍是 fast allow；第 6 次改用 `CAPTURE_STRATEGY=G1` 直接深判，但模型输出中文，被 Han 检查拦下；第 7 次把输出语言要求加强为“English only; ignore any earlier instruction to use Chinese”后，输出英文并被采用。`03-grey.json` 的 `state` 中记录了 `strategy: "G1"`。
- Han 检查：Alice `hasHan=false`，Bob `hasHan=false`。
- 原始模型响应：采用的 `userExplanation` / `suggestedAction` 保存在 `03-grey.json` 的 `state.pairDecisions[].verdict.adjudication`，`03-grey.jsonl` 的 `pair_judged` 事件保存了解释与证据。服务端没有把 provider 的原始 HTTP JSON 写入 trace，只保存解析后的字段与 `provider_call` 元数据；这一点在“遗留”中说明。

### (c) human-agent

- 采用文件：
  - 拒绝时：`04-human-agent-alice-light.png`、`04-human-agent-bob-light.png`、`04-human-agent-dual.png`
  - 完成后：`04-human-agent-completed-alice-light.png`、`04-human-agent-completed-bob-light.png`、`04-human-agent-completed-dual.png`
- 时间：拒绝 2026-11-27T07:11:12Z；完成 2026-11-27T07:11:26Z
- 模型：Agent `MiniMax-M3`（provider `minimax`）；T2/T3 记录为深判 `deepseek-flash`（adapter `deepseek`）；快速判断 Jev 已配置，但采用的 T2/T3 记录是深判
- 拒绝与完成：拒绝消息的规则为 `call-signature-incompatible`（black 规则），permission reply 为 `reject`；T2 判定列表中另有一张 `grey` / `warn` 记录，指出还有两参数调用点与测试未适配；T3 完成检查为 `warn`（“Check the related edits”）
- 画面：Agent 第一次用两参数 `applyDiscount(amount, CART_DISCOUNT_RATE)` 写 `cart.ts`，被拒绝；拒绝理由 “Edit rejected: it conflicts with Bob (human)'s change to src/pricing.ts#applyDiscount. Rule Changed a function signature. One side's call does not satisfy the other side's changed function signature. After their change: export function applyDiscount(price: number, rate: number, currency: string): number. Adapt the implementation to the current interface and behavior, or stop editing here.” 在 trace 与 AgentPanel 的 “Latest rejection” 中可见；随后 Agent 重新读取并按三参数写入成功，完成图中 `cart.ts` 为 `applyDiscount(amount, CART_DISCOUNT_RATE, Currency.USD)`。
- 重拍：4 次。前两次 Agent 在 `sleep 20` 后重新读取了 `pricing.ts`，主动补齐第三参数，没有被拒绝；第三次在任务中明确“first change 必须用读到的两参数调用”后出现拒绝，但界面显示 “Edit rejected 1 times” 且任务与边界提示之间没有空行；第四次修正复数与换行后采用。
- 说明：第三次/第四次在用户给定的英文任务后追加了一句 “Use exactly that two-argument call in the first change, even if pricing.ts changes while you sleep; do not add a third argument until an approval is rejected.”，仅用于稳定复现拒绝，不涉及判定提示词。
- Han 检查：两轮均为 Alice/Bob `hasHan=false`。

### (d) agent-agent

- 采用文件：`05-agent-agent-paused-alice-light.png`、`05-agent-agent-paused-bob-light.png`、`05-agent-agent-paused-dual.png`；另保留 `05-agent-agent-card-alice-light.png`、`05-agent-agent-card-bob-light.png`（意图差异卡片单卡）、`05-agent-agent-code-conflict-{1,2}-*` 与 `05-agent-agent-completed-*`。
- 时间：暂停 2026-11-27T07:08:11Z
- 模型：两个 Agent 均为 `MiniMax-M3`（provider `minimax`）；意图检查 `deepseek-flash`（adapter `deepseek`，decision `lock`）；意图卡片不经过快速判断 Jev
- zone / decision：意图差异 `intent-target-conflict`，卡片 `waiting`；两个 Agent 都在等待属主
- 画面：Alice 的 Agent 要求 50% off，Bob 的 Agent 要求 20% off；双方看到 “Cross-owner intent difference / Waiting for both owners”，两张任务与计划范围；英文解释 “Both collaborators target the same symbol summerSale in src/pricing.ts but require mutually incompatible behavior…”，英文折中建议 “Agree on a single discount rate, or refactor to support both via distinct named functions or a parameterized discount…”，按钮 “Accept suggestion / Have my Agent yield / Discuss in chat”。
- 重拍：2 次。第 1 次在启动第二个 Agent 时被脚本的 Agent 预算上限拦下（预算文件仍是旧的 limit=4）；提高预算后第 2 次成功。没有模型输出质量问题。
- Han 检查：Alice/Bob `hasHan=false`。

### check-secrets

`CAPTURE_LANG=en CAPTURE_TAG=en node scripts/capture-thesis-screenshots.mjs check-secrets` → `{"matches":0}`。

### codeCommit

`docs/conflict-guard/evidence/thesis-screenshots-en/config.json` 中 `codeCommit` 为 `d75ed82b7dfd870d7e07909e31d2694a3f1d2898`（合并提交）。截图时英文化改动尚未提交，因此该字段指向合并提交；截图所用的工作树内容随后提交为第 7 节的三个代码提交。

## 5. 问题与遗留

- **未能英文化的文字**：
  - 证据 JSON 中的内部字段仍有少量中文，例如 `contractChanged.detail` 的“对外接口发生变化 / 对外接口未发生变化 / 符号新增或删除，外部接口发生变化”、类型检查的“无法组合同一声明的修改范围”、调用签名的“的调用参数数量与签名不兼容”。这些字段不在界面上显示，属于内部证据/诊断文本，本次未改，以免影响冻结实验的证据格式。
  - 服务端错误消息（如 `workspacePath.ts`、`agentQuestions.ts`、`config.ts` 的参数错误）仍是中文；它们只在异常路径出现，不进入四张截图。
- **和中文版画面的差异**：
  - 英文版两位协作者都用浅色主题；中文版是 Alice 深色、Bob 浅色。
  - 英文版项目名为英文；演示项目使用 `demo/conflict-shop-en`，代码相同，README/测试名为英文。
  - black 卡片新增 “Files not yet saved to disk (2)” 一行，用于满足论文对“面板显示尚未写入磁盘”的要求；中文版该信息只在“文件写入状态”折叠区。
  - grey 图使用 G1 直接深判（见 (b)）；G3 下 Jev 判为 allow 且不升级，无法得到深度解释。这是截图配置选择，不是代码/阈值改动。
  - human-agent 任务在用户给定英文原文后追加了一句“first change 用两参数调用”的说明，以稳定复现拒绝。
- **证据目录中的重拍记录**：`04-human-agent-run-*.json` 与 `04-human-agent-completed-run-*.json` 包含 4 次 human-agent 尝试的 run/trace；采用的那次是 `2ef91e73-7b88-4ce1-a936-e30ec08b4721`，与 `04-human-agent.json` / `04-human-agent-completed.json` 中的 `run.id` 一致。其余为被替换的重拍记录，保留以便审计。
- **发现但未处理的问题**：
  - `@simplercp/conflict-guard` 的两个 replay 用例依赖被 `.gitignore` 排除的 `d1-v4` traces，本工作树缺失，测试报 `ENOENT`；未生成数据集，因为那是实验产物，不属于本次改动。
  - 客户端 `guardRuleLabels`、`statuses`、`guardCheckLabels` 在模块加载时求值；运行中切换语言时，这些常量不会立即更新（需要刷新页面）。截图在加载前写入 `simplercp.locale=en`，不受影响。
  - `config.json` 的 `codeCommit` 指向合并提交而非最终代码提交；截图时改动尚未提交，已在上面说明。
  - provider 的原始 HTTP JSON 没有落盘；采用的模型解释/建议保存在 `03-grey.json`、`05-agent-agent-paused.json` 与对应 `.jsonl` 的 `pair_judged` / `provider_call` 事件中。
  - 服务端测试的完整结果以第 7 节为准；若与本节摘要不一致，以第 7 节为准。

## 6. 复现

```bash
cd /Users/baokker/.codex/worktrees/greylock/SimpleRCPv2
pnpm install
pnpm -r build

# 终端 1：G3（black / human-agent / agent-agent）
CAPTURE_LANG=en CAPTURE_TAG=en node scripts/capture-thesis-screenshots.mjs serve
# 终端 2
CAPTURE_LANG=en CAPTURE_TAG=en node scripts/capture-thesis-screenshots.mjs black
CAPTURE_LANG=en CAPTURE_TAG=en node scripts/capture-thesis-screenshots.mjs human-agent
CAPTURE_LANG=en CAPTURE_TAG=en node scripts/capture-thesis-screenshots.mjs agent-agent

# grey 使用 G1 直接深判：重启 serve 时加 CAPTURE_STRATEGY=G1
CAPTURE_LANG=en CAPTURE_TAG=en CAPTURE_STRATEGY=G1 node scripts/capture-thesis-screenshots.mjs serve
CAPTURE_LANG=en CAPTURE_TAG=en node scripts/capture-thesis-screenshots.mjs grey

CAPTURE_LANG=en CAPTURE_TAG=en node scripts/capture-thesis-screenshots.mjs compose
CAPTURE_LANG=en CAPTURE_TAG=en node scripts/capture-thesis-screenshots.mjs check-secrets
```

## 7. 提交与最终测试记录

最终提交：

| 提交 | 标题 |
|---|---|
| `cca2923a` | `revert: remove the hard-coded Chinese participant interface` |
| `d75ed82b` | `merge: bring the Chinese and English interface switch from main into the conflict-guard build` |
| `a2f820b1` | `feat(client): translate the conflict guard interface to English` |
| `6d11cf77` | `feat(server): add a conflict guard output language` |
| `6ed517f4` | `chore(scripts): capture the conflict guard screenshots in English` |
| `3d7664b9` | `test(e2e): accept the localized panel separator label` |
| 本次证据提交（见 `git log`） | `docs(conflict-guard): add the English screenshots used by the journal paper` |

服务端完整测试：

```text
pnpm --filter @simplercp/server test
Test Files  53 passed | 2 skipped (55)
Tests       325 passed | 9 skipped (334)
Duration    302.64s
exit code   0
```

冲突相关测试：

```text
pnpm --filter @simplercp/server exec vitest run \
  src/__tests__/permissionDispatcher.test.ts \
  src/__tests__/agentGuard.integration.test.ts
```

`permissionDispatcher.test.ts` 全部通过；`agentGuard.integration.test.ts` 50/50 通过（在合并后、语言参数改动前运行；语言参数默认 zh，不改变判定路径）。

`@simplercp/conflict-guard` 完整测试：见下方“包测试”说明。

中文默认行为：

- 不设置 `CONFLICT_GUARD_LANG` / `simplercp.locale` 时，冲突面板显示“面板功能”“冲突预防”“白区”。
- 设置 `simplercp.locale=en` 后，同一面板显示 “Panel guide”“Conflict guard”“White zone”。
- 两者互斥，说明默认仍是中文，英文只在显式选择时启用。
- 服务端 `guardText` / `guardLanguage` 默认返回中文；客户端 `L()` 默认返回中文原文。

### 冲突 e2e

- `conflict-guard-ui.spec.ts`：1/1 通过（18.1s）。
- `conflict-guard-intervention.spec.ts`：rules 模式 6/6 通过（38.0s）。
- `conflict-guard-information.spec.ts`：4/4 通过（与 intervention 同轮运行）。
- `conflict-guard-adjudication.spec.ts`、`conflict-guard-agent.spec.ts`、`conflict-guard-arbitration.spec.ts`、`conflict-guard-checkpoint*.spec.ts`、`conflict-guard-replay.spec.ts` 属于需要 live/record 模型或特定实验缓存的场景，本次没有运行，以免额外模型费用与与截图无关的波动；本次改动涉及的 UI、规则判定与通知路径已由上面的 e2e 覆盖。
- 运行 UI e2e 时把 `tests/e2e/conflict-guard-ui.spec.ts` 的 separator 定位从英文名改为中英文二选一，因为 main 的 i18n 让该 aria-label 跟随界面语言；这是测试定位修复，不涉及产品逻辑。

### 包测试

`pnpm --filter @simplercp/conflict-guard test`：完整运行 323 个用例，其中 321 个通过。`src/replay/replay.test.ts` 的两个用例依赖被 `.gitignore` 排除的 `bench/datasets/d1-v4/traces/d1-0026-conflict.jsonl` 与 `d1-0149-conflict.jsonl`，本工作树没有这些文件，报 `ENOENT`；该缺失与本次改动无关。完整运行期间 `src/adjudication/provider-record.test.ts` 曾因我在测试运行中修改缓存键而短暂失败，单独重跑该文件通过（1/1），说明最终代码的 zh 缓存键与录制一致。
