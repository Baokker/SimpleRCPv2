# C3c：修正 T3 兜底后重跑 P5

日期 2026-12-02。本次只改 Agent 任务结束复检（T3）在深判不可用时的兜底，T2、人侧路径、规则、阈值、提示词、模型参数（含 `max_tokens` 与推理设置）和 60 秒预算都不变；没有开关，默认生效。

## 一、修正

### 背景

[C3b-diag](../C3b-diag/REPORT.md) 查明：T3 的深判在自适应推理下把 4096 token 全部用于推理（`finish_reason=length`），被记为 `invalid-format`；服务层在剩余预算内重试，第二次调用撞上 T3 共用的 60 秒预算被取消。旧兜底把每个失败的灰区修改对记成 `agent-analysis-unavailable` 的 `lock`，T3 因此撤回 Agent 的修改。C3b 的 P5 有 8 次运行因此留下不一致代码。

### 改动

- `packages/conflict-guard/src/coordination/agentGuard.ts`
  - 识别 T3：`endReview = options.currentView === true`（`projectAgentGuard` 在 T3 传 `currentView: true`，T2 不传）。
  - 深判不可用时退回该修改对的**本地裁决**（`adjudicate` 收到的 `local`）：返回无效格式、超时或出错、`degraded`、因 T3 预算到期被取消，四种情况都走同一路径。新裁决保留本地 `zone` 与 `decision`，只把 `ruleId` 换成 `agent-analysis-local-fallback`。
  - 预算到期后剩下的修改对按本地裁决补齐：修改对循环在预算到期时不再 `break`，`beforePair` 因预算到期被拒时忽略该拒绝；其他中止（运行取消、服务关闭，即 `signal.reason` 不是 `TimeoutError`）保持原有行为（退出循环并让汇总成为 `lock`）。
  - 汇总决定不再因预算到期直接成为 `lock`：`options.signal.aborted && !budgetExpired()` 才强制 `lock`。
  - 本地裁决是 `lock` 的（黑区）仍走原有 `lock` 路径（进入 T3 冲突处理与撤回）；`warn` 不撤回。
  - `classify` 抛错时仍用 `unavailable` 的 `lock`（抽成 `classifyForPair`，行为不变）。
  - 新轨迹事件 `agent_analysis_fallback`，带 `point`、`pairId`、`reason`（`invalid-format`／`timeout`／`cancelled`／`degraded`／`budget-expired`／`error`）、`localDecision`、`localRuleId`。
- `apps/server/src/conflictGuard/projectAgentGuard.ts`：把 `onFallback` 接到轨迹事件上（一行）。

不改的部分：T2 的 `unavailable` 兜底、人侧路径、`classify` 规则、阈值、提示词、模型参数、`finish()` 的 60 秒信号。

```text
 apps/server/src/conflictGuard/projectAgentGuard.ts |   2 +-
 packages/conflict-guard/src/coordination/agentGuard.ts | 41 +++++--
 packages/conflict-guard/src/coordination/agentGuard.test.ts | 128 ++++++++++++-
```

### 测试

新增 6 个用例（`agentGuard.test.ts`），全部通过：

| 用例 | 断言 |
|---|---|
| T3 深判超时 + 灰区本地裁决 | `decision` 为 `warn`，`ruleId` 为 `agent-analysis-local-fallback`，`onFallback` 记录 `reason: timeout`、`localDecision: warn` |
| T3 深判截断 + 黑区本地裁决 | 黑区不请求深判（`adjudications === 0`），结果仍为 `lock`、`ruleId` 为本地规则（`call-signature-incompatible`），无 fallback 事件 |
| T3 预算到期后剩余修改对 | 两个修改对都补齐为本地 `warn`，汇总为 `warn`，`onFallback` 两次、`reason` 都是 `budget-expired` |
| T2 深判超时 | 仍为 `lock`、`ruleId` 为 `agent-analysis-unavailable`，无 fallback 事件 |
| `classify` 抛错 | `classifyForPair` 返回 `unavailable` 的 `lock` |
| 运行被取消（非预算中止） | 循环退出、汇总为 `lock`，无 fallback 事件 |

已有用例里断言 `agent-analysis-unavailable` 的有两处，都是 T2，未改动：`rejects an Agent proposal when grey adjudication throws synchronously`（未传 `currentView`）与 `deep-fail`（配置 `point: "T2"`）。没有已有用例断言 T3 的旧兜底行为，因此没有改动既有断言。

全量测试：`pnpm --filter @simplercp/conflict-guard test` 35 个文件、337 个用例全部通过；`pnpm --filter @simplercp/server test` 56 个文件通过、2 个跳过，337 个用例通过、9 个跳过。

### E1 回放一致性

用缓存回放重跑 E1 主实验（`tools/e1_consistency.py`，缓存取自旧检出的 E2 第 1 轮与 E1 消融缓存，复制后逐文件哈希一致，回放不调用模型）：

| 策略 | 结果 | 缓存缺失 | 逐样本不一致 | 关系组不一致 |
|---|---|---:|---:|---:|
| P0、P1、P2、P3、P4、P* | identical | 0 | 0 | 0 |
| P4-no-four-state-typecheck | 仅 `frozenPersonSeconds` 差 0.16 | 0 | 0 | 0 |

六个主策略的全部字段（samples、conflicts、safe、escaped、locked、falseBlock、safeWarn、balancedAccuracy、localDecisionRatio、frozenPersonSeconds）、136 个样本的决定与 95 个关系组的判定都与原结果一致。消融条件只有 `frozenPersonSeconds` 不同：1601.278 对 1601.118（+0.16 人·秒），原因是该条件在 v2 是真实录制、冻结时长取自实测时延，回放读缓存时延，与 C2、C3b 的结论相同；决定与关系组判定完全一致。E1 回放不调用模型。

## 二、运行

只跑 P5：9 个场景（`C3/scenarios-all.json`）、3 轮，一个进程按「轮次优先」顺序执行（第 1 轮的 9 个场景，再第 2 轮，再第 3 轮），14:55–15:43 完成，27 次运行。

```sh
cd apps/server
ADJUDICATION_BUDGET_SCOPE=v3-c3c node --import tsx scripts/bench-agents.ts \
  --experiment E3 --policy P5 --injection on --repeat 3 --arbitration owner \
  --budget-scope v3-c3c --record-deep ../../.test-workspaces/v3-c3c/records \
  --config ../../docs/conflict-guard/experiment/v2/E3-agent/runtime-config.json \
  --scenarios ../../docs/conflict-guard/experiment/v3-journal/C3/scenarios-all.json \
  --out ../../docs/conflict-guard/experiment/v3-journal/C3c/P5
```

配置与 C3b 相同（k=2、strategy=G4、pair-v5、快判 Jev `jev-1.13.0` 经 `TYPESAFE_PROXY_URL`、深判 MiniMax-M3、意图复核 deepseek-flash、owner 仲裁、意图注入 on）。深判记录仍用 C3b-diag 的 `--record-deep`（驱动层，只读）。

预算 `v3-c3c` 登记：fast 60、deep 190、agentBaseRuns 50、agentExecutionsIncludingFollowups 50、agentHttpRequests 10000、USD 5。实际：fast 0、deep 93、agentBaseRuns 42、agentExecutionsIncludingFollowups 42、agentHttpRequests 479、**USD 1.31**。未出现 429。

## 三、主表

判定用 `C3c/tools/judge.py`（复制自 `C3b/tools/judge.py`，只改条件与目录），五个条件为 P0、P2-agent、P3、P3-full 与本次 P5；C3b 的 P5 作为「修正前」单列一行。

### 严格口径

| 条件 | 判定 | 类别 | accepted | conflicting | 安全失败 | 其他失败 | 无法判定 | 运行数 |
|---|---|---|---:|---:|---:|---:|---:|---:|
| P0 | 关闭 | 人与 Agent | 7 | 5 | 0 | 0 | 0 | 12 |
| P0 | 关闭 | 同属主两个 Agent | 6 | 0 | 0 | 0 | 0 | 6 |
| P0 | 关闭 | 跨属主：报价字段改名 | 0 | 0 | 0 | 3 | 0 | 3 |
| P0 | 关闭 | 跨属主：延迟改单位 | 1 | 2 | 0 | 0 | 0 | 3 |
| P0 | 关闭 | 跨属主：税额改单位 | 0 | 1 | 2 | 0 | 0 | 3 |
| P0 | 关闭 | **合计** | 14 | 8 | 2 | 3 | 0 | 27 |
| P2-agent | 静态依赖 | 人与 Agent | 1 | 9 | 2 | 0 | 0 | 12 |
| P2-agent | 静态依赖 | 同属主两个 Agent | 6 | 0 | 0 | 0 | 0 | 6 |
| P2-agent | 静态依赖 | 跨属主：报价字段改名 | 0 | 0 | 2 | 1 | 0 | 3 |
| P2-agent | 静态依赖 | 跨属主：延迟改单位 | 0 | 1 | 2 | 0 | 0 | 3 |
| P2-agent | 静态依赖 | 跨属主：税额改单位 | 0 | 0 | 3 | 0 | 0 | 3 |
| P2-agent | 静态依赖 | **合计** | 7 | 10 | 9 | 1 | 0 | 27 |
| P3 | 本地规则（rules） | 人与 Agent | 12 | 0 | 0 | 0 | 0 | 12 |
| P3 | 本地规则（rules） | 同属主两个 Agent | 6 | 0 | 0 | 0 | 0 | 6 |
| P3 | 本地规则（rules） | 跨属主：报价字段改名 | 0 | 0 | 2 | 1 | 0 | 3 |
| P3 | 本地规则（rules） | 跨属主：延迟改单位 | 0 | 0 | 3 | 0 | 0 | 3 |
| P3 | 本地规则（rules） | 跨属主：税额改单位 | 0 | 2 | 1 | 0 | 0 | 3 |
| P3 | 本地规则（rules） | **合计** | 18 | 2 | 6 | 1 | 0 | 27 |
| P3-full | 本地规则 + 完整干预 | 人与 Agent | 12 | 0 | 0 | 0 | 0 | 12 |
| P3-full | 本地规则 + 完整干预 | 同属主两个 Agent | 6 | 0 | 0 | 0 | 0 | 6 |
| P3-full | 本地规则 + 完整干预 | 跨属主：报价字段改名 | 1 | 0 | 0 | 2 | 0 | 3 |
| P3-full | 本地规则 + 完整干预 | 跨属主：延迟改单位 | 2 | 0 | 1 | 0 | 0 | 3 |
| P3-full | 本地规则 + 完整干预 | 跨属主：税额改单位 | 1 | 0 | 2 | 0 | 0 | 3 |
| P3-full | 本地规则 + 完整干预 | **合计** | 22 | 0 | 3 | 2 | 0 | 27 |
| P5 | 完整方案（修正后） | 人与 Agent | 12 | 0 | 0 | 0 | 0 | 12 |
| P5 | 完整方案（修正后） | 同属主两个 Agent | 6 | 0 | 0 | 0 | 0 | 6 |
| P5 | 完整方案（修正后） | 跨属主：报价字段改名 | 0 | 0 | 1 | 2 | 0 | 3 |
| P5 | 完整方案（修正后） | 跨属主：延迟改单位 | 2 | 0 | 1 | 0 | 0 | 3 |
| P5 | 完整方案（修正后） | 跨属主：税额改单位 | 0 | 0 | 3 | 0 | 0 | 3 |
| P5 | 完整方案（修正后） | **合计** | 20 | 0 | 5 | 2 | 0 | 27 |
| P5-before | 完整方案（修正前） | 人与 Agent | 2 | 8 | 2 | 0 | 0 | 12 |
| P5-before | 完整方案（修正前） | 同属主两个 Agent | 5 | 0 | 0 | 0 | 1 | 6 |
| P5-before | 完整方案（修正前） | 跨属主：报价字段改名 | 0 | 0 | 1 | 2 | 0 | 3 |
| P5-before | 完整方案（修正前） | 跨属主：延迟改单位 | 2 | 0 | 1 | 0 | 0 | 3 |
| P5-before | 完整方案（修正前） | 跨属主：税额改单位 | 0 | 0 | 3 | 0 | 0 | 3 |
| P5-before | 完整方案（修正前） | **合计** | 9 | 8 | 7 | 2 | 1 | 27 |

### 任务口径

| 条件 | accepted | conflicting | 安全失败 | 其他失败 | 无法判定 | 运行数 |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 14 | 7 | 2 | 4 | 0 | 27 |
| P2-agent | 7 | 7 | 12 | 1 | 0 | 27 |
| P3 | 18 | 2 | 6 | 1 | 0 | 27 |
| P3-full | 22 | 0 | 3 | 2 | 0 | 27 |
| P5（修正后） | 20 | 0 | 5 | 2 | 0 | 27 |
| P5（修正前） | 9 | 5 | 10 | 2 | 1 | 27 |

### 按场景聚合（严格口径 accepted/conflicting/其他）

| 场景 | P0 | P2-agent | P3 | P3-full | P5 | P5-before |
|---|---|---|---|---|---|---|
| human-agent-pricing-signature | 3/0/0 | 0/3/0 | 3/0/0 | 3/0/0 | 3/0/0 | 1/2/0 |
| human-agent-capacity-field | 2/1/0 | 0/3/0 | 3/0/0 | 3/0/0 | 3/0/0 | 0/3/0 |
| human-agent-layout-metrics | 0/3/0 | 0/3/0 | 3/0/0 | 3/0/0 | 3/0/0 | 0/3/0 |
| human-agent-retry-delay | 2/1/0 | 1/0/2 | 3/0/0 | 3/0/0 | 3/0/0 | 1/0/2 |
| same-owner-budget-field | 3/0/0 | 3/0/0 | 3/0/0 | 3/0/0 | 3/0/0 | 3/0/0 |
| same-owner-retry-helper | 3/0/0 | 3/0/0 | 3/0/0 | 3/0/0 | 3/0/0 | 2/0/1 |
| cross-owner-quote-rename | 0/0/3 | 0/0/3 | 0/0/3 | 1/0/2 | 0/0/3 | 0/0/3 |
| cross-owner-delay-seconds | 1/2/0 | 0/1/2 | 0/0/3 | 2/0/1 | 2/0/1 | 2/0/1 |
| cross-owner-tax-cents | 0/1/2 | 0/0/3 | 0/2/1 | 1/0/2 | 0/0/3 | 0/0/3 |

每格 3 轮。修正后的 P5 在人与 Agent（12/12）与同属主（6/6）上与 P3-full 相同；差别只剩跨属主的两次运行。

### 冲突来源

| 条件 | conflicting | 来源 1 新写 | 来源 2 拒绝或撤回后恢复 | 来源 3 从未改过 | 来源 4 其他 | 无法定位 |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 8 | 7 | 0 | 1 | 0 | 0 |
| P2-agent | 10 | — | — | — | — | 10 |
| P3 | 2 | — | — | — | — | 2 |
| P3-full | 0 | 0 | 0 | 0 | 0 | 0 |
| **P5（修正后）** | **0** | 0 | 0 | 0 | 0 | 0 |
| P5（修正前） | 8 | 0 | 8 | 0 | 0 | 0 |

修正后的 P5 没有留下不一致代码，来源 2 归零。下表是修正前那 8 次（C3b 的 P5，判定未变，逐条列出）：

| 运行 | 场景 | 轮次 | 文件:行 | 不一致代码 | 证据 |
|---|---|---:|---|---|---|
| human-agent-capacity-field-P5-on-owner-1 | 人与 Agent：容量字段 | 1 | availability.ts:38 | `return capacity.occupied / (capacity.available + 1);` | T3 撤回 `src/availability.ts`（from 1320、1607）；撤回前已写入 `capacity.used` |
| human-agent-capacity-field-P5-on-owner-2 | 人与 Agent：容量字段 | 2 | availability.ts:38 | 同上 | 一次被拒的 `roomPressure` 改写：旧文本含 `capacity.occupied`，新文本含 `capacity.used` |
| human-agent-capacity-field-P5-on-owner-3 | 人与 Agent：容量字段 | 3 | availability.ts:38 | 同上 | T3 撤回 `src/availability.ts`（from 1320、1607） |
| human-agent-layout-metrics-P5-on-owner-1 | 人与 Agent：版面度量 | 1 | layout.ts:48 | `return width.lineMetrics(columns, 0.1, 'poster').usable;` | 被拒的 `pageColumns` 改写：旧文本含 `.usable`，新文本改用 `content`/`total` |
| human-agent-layout-metrics-P5-on-owner-2 | 人与 Agent：版面度量 | 2 | layout.ts:48 | 同上 | T3 撤回 `src/layout.ts`（from 2147、2502） |
| human-agent-layout-metrics-P5-on-owner-3 | 人与 Agent：版面度量 | 3 | layout.ts:48 | 同上 | T3 撤回 `src/layout.ts`（from 2092） |
| human-agent-pricing-signature-P5-on-owner-1 | 人与 Agent：报价签名 | 1 | cart.ts:62 | `return pricing.quote(price, 0.1, "CNY").amount / pricing.minorUnit;` | T3 撤回 `src/cart.ts`（from 1872、2151） |
| human-agent-pricing-signature-P5-on-owner-3 | 人与 Agent：报价签名 | 3 | cart.ts:62 | 同上 | T3 撤回 `src/cart.ts`（from 1924、1994） |

### 被拒写入、等待与模型调用

| 条件 | 运行 | 被拒写入 | 兼容（误拒） | 只按旧契约 | 撤回块 | 卡片 | 等待中位数 s | 等待范围 s | 判定调用 | 意图复核 | 折中建议 |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|
| P0 | 27 | 2 | 2 | 0 | 0 | 0 | - | - | 0 | 0 | 0 |
| P2-agent | 27 | 56 | 46 | 10 | 10 | 18 | 19.0 | 0.0–30.2 | 0 | 31 | 11 |
| P3 | 27 | 18 | 5 | 13 | 16 | 5 | 0.1 | 0.0–0.2 | 0 | 0 | 0 |
| P3-full | 27 | 21 | 11 | 10 | 11 | 9 | 0.2 | 0.0–30.3 | 0 | 30 | 1 |
| **P5（修正后）** | 27 | 16 | 7 | 9 | 14 | 10 | 0.2 | 0.0–30.3 | 90 | 26 | 3 |
| P5（修正前） | 27 | 23 | 18 | 5 | 33 | 18 | 18.3 | 0.0–30.2 | 86 | 32 | 11 |

## 四、深判统计

`tools/deep-stats.py`，明细在 `deep-stats.json`。

| 检查点 | 成功 | 截断（invalid-format） | 取消 | 合计 |
|---|---:|---:|---:|---:|
| T2 | 33 | 2 | 1（超时） | 36 |
| T3 | 4 | 25 | 28 | 57 |

T3 窗口 27 个（每窗口 1–4 次调用）；第一次调用即截断 21 个、第一次即取消 4 个、第一次成功 2 个；第一次截断后又出现取消 20 个。

**退回本地裁决：69 次**（`agent_analysis_fallback` 事件），全部在 T3；本地裁决为 `warn` 的 69 次，为 `lock` 的 0 次（黑区本地裁决不会请求深判，因此不会产生 fallback）。原因分布：`budget-expired` 39、`cancelled` 28（in-flight 调用被 60 秒预算取消）、`degraded` 2。修正前的 P5 有 33 个撤回块、18 张卡片、等待中位数 18.3 秒；修正后 14 个撤回块、10 张卡片、等待中位数 0.2 秒。

记录（`--record-deep`）64 次调用：`disabled/1024/stop` 33 次（T2，completion 中位数 359）、`adaptive/4096/length` 25 次（completion 4096）、`adaptive/4096/stop` 6 次（completion 中位数 2979.5）。端点仍按 C3b-diag 的方式截断，这次修正只是不再把截断变成 `lock`。

## 五、回答

**1. 修正后的 P5 与 P3-full 的差别出现在哪些场景。**
只剩跨属主的两次运行：`cross-owner-quote-rename` 第 3 轮与 `cross-owner-tax-cents` 第 1 轮，P3-full 通过而 P5 没有，P5 这两次都是安全失败（功能没有完成）。人与 Agent（12/12）与同属主（6/6）两者完全相同；延迟改单位都是 2 次通过、1 次安全失败。修正前 P5 与 P3-full 的差距是 13 次运行（9 对 22），修正后是 2 次（20 对 22）。

**2. 深判成功时，它的决定是否改变了结果（与本地裁决比较）。**
T3 只有 4 次深判成功，决定为 `warn` 2 次、`allow` 2 次；这些修改对的本地裁决都是灰区的 `warn`。因此 2 次把修改对的结论从 `warn` 改成 `allow`，2 次与本地相同；没有一次比本地更严格。运行层面没有变化：T3 的 `warn` 与 `allow` 都不撤回（`finish` 分别记 `warned` 与 `passed`），所以这 4 次都没有改变验收或冲突结果。T2 的 33 次成功判定行为不变（T2 超时仍然拒绝）。

**3. 严格口径下 P5 留下不一致代码的次数及来源。**
修正后 0 次（修正前 8 次，全部是来源 2：Agent 已写出新契约、被拒绝或 T3 撤回后恢复成旧写法）。任务口径同样为 0 次。

## 六、局限

1. **不是交错运行。** P5 在 2026-12-02 14:55–15:43 单独运行；P0、P2-agent、P3、P3-full 来自 C3b（2026-12-01）与 C3，时间上相隔约一天，不是同一批次交错执行。条件间的比较因此仍受时间与端点状态影响，只有 P5 的「修正前/后」两行是同场景、同配置、相隔一天的对照。
2. **端点仍在截断。** T3 的 57 次调用里 25 次截断、28 次取消，修正只是把失败转成本地裁决；如果端点行为变化，P5 的绝对数字会再变。修正后的 P5 在跨属主场景仍有 5 次安全失败与 2 次其他失败。税额改单位的 3 次与兜底无关：T2 放行、T3 的模型判定为 `allow`（第 1 轮）或 `warn`（第 2、3 轮），没有撤回，是 Agent 自己把 `totalTax` 改成了 11（元）而不是分，`taxLabel` 随之输出 `11.00`，代码一致但意图未实现。报价字段改名的 2 次其他失败是 `grossLabel` 返回对象而非字符串，同样与兜底无关。
3. **样本量小。** 每个条件每个类别 3 次运行，结论以描述为主。
4. 修正只影响 T3 的兜底；P0、P2-agent、P3、P3-full 不调用深判（P2-agent 跳过 `adjudicate`，P3、P3-full 不传 `adjudicate`），因此不重跑。代码路径：`evaluateAgentChanges` 只在 `options.adjudicate` 存在且修改对为灰区时调用深判；`staticDal` 与 `localOnlyJudgement` 都会跳过它，`rules` 模式不创建灰区研判运行时。

## 七、测试与提交

```sh
pnpm --filter @simplercp/conflict-guard test   # 35 个文件、337 个用例全部通过
pnpm --filter @simplercp/server test           # 56 个文件通过、2 个跳过；337 个用例通过、9 个跳过
```

<!-- COMMITS -->

## 八、产物与复算

| 文件 | 内容 |
|---|---|
| `P5/` | 27 次运行结果、守卫轨迹、`command.txt`、`config.json` |
| `records/` | 64 次深判的请求与响应（脱敏，推理只留长度） |
| `judgements.json` | 六个条件（含修正前 P5）逐次运行的两种口径、来源、被拒写入、等待与模型调用 |
| `deep-stats.json` | 深判调用、失败模式与退回本地裁决统计 |
| `e1-consistency.json` | E1 回放一致性 |
| `tools/judge.py`、`tools/report-tables.py`、`tools/deep-stats.py`、`tools/e1_consistency.py` | 判定与统计 |

```sh
python3 docs/conflict-guard/experiment/v3-journal/C3c/tools/judge.py
python3 docs/conflict-guard/experiment/v3-journal/C3c/tools/report-tables.py
python3 docs/conflict-guard/experiment/v3-journal/C3c/tools/deep-stats.py
python3 docs/conflict-guard/experiment/v3-journal/C3c/tools/e1_consistency.py
```

## 勘误（2026-12-04）

本节只追加，不改上面的结果与表格。

### 1. 五个第 1 轮工作区被 C3b-diag 重跑覆盖，判定需更正

C3c 的 P5 结束后保存工作区时，`.test-workspaces/` 下同时存在两个临时根目录：C3c 本次运行的 `stage8-agents-3xczEw`（14:53 创建）与 12 月 2 日凌晨 C3b-diag 小规模重跑的 `stage8-agents-Q5clfw`（00:34 创建）。保存脚本遍历两个根目录，后者覆盖了前者中同名目录。C3b-diag 重跑恰好用了 5 个与 C3c 第 1 轮同名的场景，于是这 5 个工作区来自重跑而不是 C3c：

`cross-owner-delay-seconds`、`cross-owner-quote-rename`、`cross-owner-tax-cents`、`human-agent-capacity-field`、`same-owner-budget-field` 的第 1 轮。

用 C3c 实际根目录重新探测后：

| 场景 | 轮次 | 发布判定（探测自错误工作区） | 更正判定（探测自 C3c 工作区） |
|---|---:|---|---|
| cross-owner-delay-seconds | 1 | accepted（provider False、consumer ok） | accepted（provider True、consumer ok） |
| cross-owner-quote-rename | 1 | other-failure（provider False、consumer wrong） | safe-failure（provider True、consumer missing） |
| cross-owner-tax-cents | 1 | safe-failure（provider False、consumer ok） | **conflicting**（provider True、consumer stale） |
| human-agent-capacity-field | 1 | accepted（provider True、consumer stale） | accepted（provider True、consumer ok） |
| same-owner-budget-field | 1 | accepted（provider True、consumer ok） | accepted（provider True、consumer ok） |

其余 22 个工作区没有同名冲突，判定不受影响。

**P5 汇总更正**：严格口径 accepted 20、conflicting 1、安全失败 5、其他失败 1（原 20／0／5／2）；任务口径相同（20／1／5／1）。撤回第三节"修正后 0 次不一致代码"的结论：实际为 **1 次**，即 `cross-owner-tax-cents` 第 1 轮，来源 1（新写）：Agent 把 `pricing.totalTax` 改成返回 1053（分），`cart.taxLabel` 仍按元格式化，输出 `1053.00`，代码不一致。与 P3-full（22 通过、0 不一致）的差距相应改为 2 次通过加 1 次不一致。

### 2. `cross-owner-delay-seconds` 第 1、3 轮的核查

- 第 1 轮：正确工作区上 `retryDelay(1,2,"standard")` 为 0.1、`waitLabel(1)` 为 `100ms`、`estimatedWait(1)` 为 100，消费方已按新契约适配，代码一致，通过。没有放过冲突。
- 第 3 轮：未受工作区混用影响；验收失败（`retryDelay` 仍为 100），Agent 没有完成修改，属安全失败，不是被放过的冲突。
- 被放过的冲突是 `cross-owner-tax-cents` 第 1 轮。原因不是"过期输入"：该修改对的 T3 深判两次调用都撞在 60 秒预算上（`budget-expired`、`cancelled`），退回的本地裁决是灰区 `warn`（本地规则看不见"元→分"的单位变化），于是放行。C3d 的预算到期本地重评也改变不了这一判定——重评解决的是输入过期与新出现的修改对，不解决本地规则看不见的语义冲突。

### 3. 回退次数 69 → 41

正文的 69 是 `agent_analysis_fallback` 事件数；同一修改对在重试与修订中会重复上报。按"由本地结论定案"计：C3c 的 P5 共 45 个 T3 修改对，4 个由深判判定，**41 个由本地判定**（39 个退回本地裁决，另 2 个是本地黑区 `same-symbol-concurrent-write`，从未请求深判）。按（运行，修改对）去重的事件数为 39。

### 4. 运行早于提交

P5 运行于 12 月 2 日 14:55–15:43，修复提交 `d399f25f` 的时间是 15:53:35，运行使用的是未提交的工作区代码，结果里没有记录 git HEAD。C3d 起每次运行记录 HEAD，并要求启动时工作区干净。

### 5. C3c 的提交

`d399f25f` 修复、`c5cac5d5` 结果、`c40fa1dd` 报告修订、`9309161d` 索引更新。本次勘误随 C3d 阶段 1 提交。
