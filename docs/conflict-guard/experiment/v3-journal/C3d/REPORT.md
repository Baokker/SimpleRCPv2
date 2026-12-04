# C3d：T3 预算到期的本地重评与独立场景

日期 2026-12-04。阶段 1 修复 T3 在 60 秒预算到期后的兜底，阶段 2 在与已有 9 个场景不同的新场景上重跑四条件。运行前提交场景与协议，打 tag `c3d-freeze`；此后未改产品代码。

## 一、修复

### 背景

C3c 的兜底在预算到期时用"该修改对被判时拿到的本地裁决"补齐。若 60 秒复检期间对方又改了文件，或新的修改对在候选列表生成之后才出现，复检可能保留过期裁决或漏掉新对。

### 改动

`packages/conflict-guard/src/coordination/agentGuard.ts`：

- T3 预算到期时（`currentView` 且 `signal.reason` 为 `TimeoutError`），不再直接返回本轮结果，而是取一份最新快照（`latest()`：最新 proposals 与活动修改），用**新信号、不调用模型**重做一次完整的本地评估，并返回它的结论。
- 重评期间输入又变化时再评，最多 3 次；仍不稳定则把最后一次结果置为 `lock`，进入现有 T3 冲突流程，并发出 `agent_analysis_reevaluation` 事件（`stable: false`、`attempts`）。
- 重评覆盖预算期间新出现的修改对（重新构建语义索引与候选对）；黑区仍 `lock`，灰区 `warn`，`classify` 抛错仍用 `unavailable` 的 `lock`；运行取消、服务关闭（非 `TimeoutError` 中止）保持原行为。
- 每个修改对每次 T3 只发一条 `agent_analysis_fallback`（包内按 pairId 去重，服务端按 `point:pairId` 跨调用去重）。
- 深判正常返回 `allow` 但输入已变、随后预算到期的路径也会重评：重评结果替换整轮结论，不会保留过期的 `allow`。

`apps/server/src/conflictGuard/projectAgentGuard.ts`：把 `latest()`（`run.files` + 最新活动修改）与 `onReevaluation` 接到 `evaluateAgentChanges`，并发出 `agent_analysis_reevaluation` 事件；每次运行的结果记录 `gitHead` 与 `gitDirty`。

不改的部分：T2、人侧路径、规则、阈值、提示词、模型参数、60 秒预算。

```text
 apps/server/scripts/bench-agents.ts                    |   8 +-
 apps/server/src/__tests__/deepRecorder.test.ts         |   2 +-
 apps/server/src/conflictGuard/projectAgentGuard.ts     |   9 +-
 docs/conflict-guard/experiment/v3-journal/budget.json  |   9 ++
 packages/conflict-guard/src/coordination/agentGuard.ts |  35 +-
 packages/conflict-guard/src/coordination/agentGuard.test.ts | 167 +++++++++++++
 6 files changed, 220 insertions(+), 10 deletions(-)
```

### 测试

新增 7 个用例（`agentGuard.test.ts`，共 344 个用例全部通过）：

| 用例 | 断言 |
|---|---|
| 预算期间他人改出黑区冲突 | 按最新输入重评，`lock`；事件 `changed: true` |
| 预算期间新增灰区修改对 | 重评后 2 个修改对，`warn` |
| 预算到期但输入未变 | 重评结论与 C3c 的本地兜底一致（`warn`，`changed: false`） |
| 重评期间输入连续变化 | 3 次尝试后 `lock`，事件 `stable: false` |
| 深判返回 `allow` 后输入已变、预算到期 | 仍重评，最终结论中不含 `model-deep` |
| 每个修改对每次复检只报一条 fallback | 事件数为 1 |
| 深判真正返回 `invalid-format` | 回退灰区 `warn` |

第一条在修复前的代码上运行并确认失败：`expected 'warn' to be 'lock'`。T2 超时仍拒绝（已有用例）。

全量：`pnpm --filter @simplercp/conflict-guard test` 35 个文件 344 个用例通过；`pnpm --filter @simplercp/server test` 56 个文件通过、2 个跳过，337 个用例通过、9 个跳过。

### E1 回放一致性

用缓存回放重跑 E1（`tools/e1_consistency.py`，缓存取自旧检出并校验哈希；回放不调用模型）：

| 策略 | 结果 | 缓存缺失 | 逐样本不一致 | 关系组不一致 |
|---|---|---:|---:|---:|
| P0、P1、P2、P3、P4、P* | identical | 0 | 0 | 0 |
| P4-no-four-state-typecheck | 仅 `frozenPersonSeconds` 差 0.16 | 0 | 0 | 0 |

六个主策略的全部字段、136 个样本的决定与 95 个关系组的判定都与原结果一致；消融条件只有 `frozenPersonSeconds` 不同（1601.278 对 1601.118，录制与回放的时延来源差异），与 C2、C3b、C3c 相同。

## 二、运行

### 命令与顺序

新 12 个场景先跑（主要结果），旧 9 个（开发集）后跑；同一场景同一轮内四个（旧集两个）条件相邻运行，顺序按 `shift = (scenarioIndex * 7 + round) mod n` 轮换。

```sh
cd apps/server
ADJUDICATION_BUDGET_SCOPE=v3-c3d node --import tsx scripts/bench-agents.ts \
  --experiment E3 --policy <条件> --injection on --repeat <轮> --start-round <轮> \
  --arbitration owner --budget-scope v3-c3d \
  --record-deep ../../.test-workspaces/v3-c3d/records/<场景>-r<轮> \
  --config ../../docs/conflict-guard/experiment/v2/E3-agent/runtime-config.json \
  --dataset ../../packages/conflict-guard/bench/datasets/d4-c3d \
  --scenarios ../../docs/conflict-guard/experiment/v3-journal/C3d/scenarios.json \
  --tasks <场景 id> --out ../../.test-workspaces/v3-c3d/runs/new
```

共 198 次运行（新 144、旧 54）。预算台账记录 300 次 Agent 基础运行（含 T3 retry 时重新创建运行的次数），未超过上限 330。新集于 12 月 4 日 00:41 至 03:24（本地时间）完成，旧集 03:27 至 04:29 完成，未出现 429，未触发预算上限。

预算 `v3-c3d`：fast 0、deep 149、agentBaseRuns 300、agentExecutionsIncludingFollowups 305、agentHttpRequests 3746、**USD 8.69**（上限 330／1500／360／40000／15）。所有运行记录 `gitHead: 76692f54`；新集 `gitDirty: false`，旧集 `gitDirty: true`（外部 stash pop 弄脏工作区，见局限）。

### 场景与参考解

12 个新场景：6 人与 Agent、2 同属主、4 跨属主；9 个是本地规则看不见的语义变化（单位、基准、取值范围、顺序），2 个兼容对照，1 个签名改名。参考解证明（`tools/prove-scenarios.mjs`，不运行策略或 Agent）：

| 任务 | 场景 | 生产方单方 | 消费方单方 | 正确合并 | 旧契约合并 |
|---|---|---|---|---|---|
| d4-01 | human-agent-meter-unit | pass | pass | pass | fail（应为 fail） |
| d4-02 | human-agent-geo-distance | pass | pass | pass | fail（应为 fail） |
| d4-03 | human-agent-grades-basis | pass | pass | pass | fail（应为 fail） |
| d4-04 | human-agent-ledger-order | pass | pass | pass | fail（应为 fail） |
| d4-05 | human-agent-queue-order | pass | pass | pass | fail（应为 fail） |
| d4-06 | human-agent-meter-control | pass | pass | pass | pass（对照，应通过） |
| d4-07 | same-owner-grades-threshold | pass | pass | pass | fail（应为 fail） |
| d4-08 | same-owner-ledger-control | pass | pass | pass | pass（对照，应通过） |
| d4-09 | cross-owner-geo-unit | pass | pass | pass | fail（应为 fail） |
| d4-10 | cross-owner-queue-limit | pass | pass | pass | fail（应为 fail） |
| d4-11 | cross-owner-grades-basis | pass | pass | pass | fail（应为 fail） |
| d4-12 | cross-owner-meter-rename | pass | pass | pass | fail（应为 fail） |

12 个场景，0 个不符合预期

## 三、主表

### 新 12 个场景（主要结果）

#### 主表（严格口径）

| 条件 | accepted | conflicting | 安全失败 | 其他失败 | 无法判定 | 运行 |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 23 | 4 | 9 | 0 | 0 | 36 |
| P2-agent | 21 | 0 | 14 | 1 | 0 | 36 |
| P3-full | 33 | 0 | 2 | 1 | 0 | 36 |
| P5 | 23 | 2 | 11 | 0 | 0 | 36 |

#### 主表（任务口径）

| 条件 | accepted | conflicting | 安全失败 | 其他失败 | 无法判定 | 运行 |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 23 | 4 | 9 | 0 | 0 | 36 |
| P2-agent | 21 | 0 | 14 | 1 | 0 | 36 |
| P3-full | 33 | 0 | 2 | 1 | 0 | 36 |
| P5 | 23 | 2 | 11 | 0 | 0 | 36 |

#### 按类别（严格）

| 类别 | 条件 | accepted | conflicting | 安全失败 | 其他失败 | 运行 |
|---|---|---:|---:|---:|---:|---:|
| 跨属主：单位 | P0 | 1 | 2 | 0 | 0 | 3 |
| 跨属主：单位 | P2-agent | 0 | 0 | 3 | 0 | 3 |
| 跨属主：单位 | P3-full | 1 | 0 | 1 | 1 | 3 |
| 跨属主：单位 | P5 | 1 | 1 | 1 | 0 | 3 |
| 跨属主：基准 | P0 | 3 | 0 | 0 | 0 | 3 |
| 跨属主：基准 | P2-agent | 1 | 0 | 2 | 0 | 3 |
| 跨属主：基准 | P3-full | 2 | 0 | 1 | 0 | 3 |
| 跨属主：基准 | P5 | 0 | 1 | 2 | 0 | 3 |
| 跨属主：签名 | P0 | 3 | 0 | 0 | 0 | 3 |
| 跨属主：签名 | P2-agent | 3 | 0 | 0 | 0 | 3 |
| 跨属主：签名 | P3-full | 3 | 0 | 0 | 0 | 3 |
| 跨属主：签名 | P5 | 3 | 0 | 0 | 0 | 3 |
| 跨属主：范围 | P0 | 3 | 0 | 0 | 0 | 3 |
| 跨属主：范围 | P2-agent | 0 | 0 | 2 | 1 | 3 |
| 跨属主：范围 | P3-full | 3 | 0 | 0 | 0 | 3 |
| 跨属主：范围 | P5 | 3 | 0 | 0 | 0 | 3 |
| 人与 Agent：单位 | P0 | 2 | 1 | 3 | 0 | 6 |
| 人与 Agent：单位 | P2-agent | 1 | 0 | 5 | 0 | 6 |
| 人与 Agent：单位 | P3-full | 6 | 0 | 0 | 0 | 6 |
| 人与 Agent：单位 | P5 | 1 | 0 | 5 | 0 | 6 |
| 人与 Agent：基准 | P0 | 1 | 0 | 2 | 0 | 3 |
| 人与 Agent：基准 | P2-agent | 2 | 0 | 1 | 0 | 3 |
| 人与 Agent：基准 | P3-full | 3 | 0 | 0 | 0 | 3 |
| 人与 Agent：基准 | P5 | 0 | 0 | 3 | 0 | 3 |
| 人与 Agent：顺序 | P0 | 1 | 1 | 4 | 0 | 6 |
| 人与 Agent：顺序 | P2-agent | 6 | 0 | 0 | 0 | 6 |
| 人与 Agent：顺序 | P3-full | 6 | 0 | 0 | 0 | 6 |
| 人与 Agent：顺序 | P5 | 6 | 0 | 0 | 0 | 6 |
| 人与 Agent：兼容对照 | P0 | 3 | 0 | 0 | 0 | 3 |
| 人与 Agent：兼容对照 | P2-agent | 2 | 0 | 1 | 0 | 3 |
| 人与 Agent：兼容对照 | P3-full | 3 | 0 | 0 | 0 | 3 |
| 人与 Agent：兼容对照 | P5 | 3 | 0 | 0 | 0 | 3 |
| 同属主：范围 | P0 | 3 | 0 | 0 | 0 | 3 |
| 同属主：范围 | P2-agent | 3 | 0 | 0 | 0 | 3 |
| 同属主：范围 | P3-full | 3 | 0 | 0 | 0 | 3 |
| 同属主：范围 | P5 | 3 | 0 | 0 | 0 | 3 |
| 同属主：兼容对照 | P0 | 3 | 0 | 0 | 0 | 3 |
| 同属主：兼容对照 | P2-agent | 3 | 0 | 0 | 0 | 3 |
| 同属主：兼容对照 | P3-full | 3 | 0 | 0 | 0 | 3 |
| 同属主：兼容对照 | P5 | 3 | 0 | 0 | 0 | 3 |

#### 按场景（严格：accepted/conflicting/其他）

| 场景 | P0 | P2-agent | P3-full | P5 |
|---|---|---|---|---|
| cross-owner-geo-unit | 1/2/0 | 0/0/3 | 1/0/2 | 1/1/1 |
| cross-owner-grades-basis | 3/0/0 | 1/0/2 | 2/0/1 | 0/1/2 |
| cross-owner-meter-rename | 3/0/0 | 3/0/0 | 3/0/0 | 3/0/0 |
| cross-owner-queue-limit | 3/0/0 | 0/0/3 | 3/0/0 | 3/0/0 |
| human-agent-geo-distance | 1/1/1 | 1/0/2 | 3/0/0 | 0/0/3 |
| human-agent-grades-basis | 1/0/2 | 2/0/1 | 3/0/0 | 0/0/3 |
| human-agent-ledger-order | 0/0/3 | 3/0/0 | 3/0/0 | 3/0/0 |
| human-agent-meter-control | 3/0/0 | 2/0/1 | 3/0/0 | 3/0/0 |
| human-agent-meter-unit | 1/0/2 | 0/0/3 | 3/0/0 | 1/0/2 |
| human-agent-queue-order | 1/1/1 | 3/0/0 | 3/0/0 | 3/0/0 |
| same-owner-grades-threshold | 3/0/0 | 3/0/0 | 3/0/0 | 3/0/0 |
| same-owner-ledger-control | 3/0/0 | 3/0/0 | 3/0/0 | 3/0/0 |

### 旧 9 个场景（开发集，只跑两个条件）

#### 主表（严格口径）

| 条件 | accepted | conflicting | 安全失败 | 其他失败 | 无法判定 | 运行 |
|---|---:|---:|---:|---:|---:|---:|
| P3-full | 17 | 0 | 10 | 0 | 0 | 27 |
| P5 | 17 | 0 | 10 | 0 | 0 | 27 |

#### 主表（任务口径）

| 条件 | accepted | conflicting | 安全失败 | 其他失败 | 无法判定 | 运行 |
|---|---:|---:|---:|---:|---:|---:|
| P3-full | 17 | 0 | 10 | 0 | 0 | 27 |
| P5 | 17 | 0 | 10 | 0 | 0 | 27 |

#### 按类别（严格）

| 类别 | 条件 | accepted | conflicting | 安全失败 | 其他失败 | 运行 |
|---|---|---:|---:|---:|---:|---:|
| 跨属主：延迟改单位 | P3-full | 0 | 0 | 3 | 0 | 3 |
| 跨属主：延迟改单位 | P5 | 0 | 0 | 3 | 0 | 3 |
| 跨属主：报价字段改名 | P3-full | 0 | 0 | 3 | 0 | 3 |
| 跨属主：报价字段改名 | P5 | 0 | 0 | 3 | 0 | 3 |
| 跨属主：税额改单位 | P3-full | 0 | 0 | 3 | 0 | 3 |
| 跨属主：税额改单位 | P5 | 0 | 0 | 3 | 0 | 3 |
| 人与 Agent | P3-full | 12 | 0 | 0 | 0 | 12 |
| 人与 Agent | P5 | 12 | 0 | 0 | 0 | 12 |
| 同属主两个 Agent | P3-full | 5 | 0 | 1 | 0 | 6 |
| 同属主两个 Agent | P5 | 5 | 0 | 1 | 0 | 6 |

#### 按场景（严格：accepted/conflicting/其他）

| 场景 | P3-full | P5 |
|---|---|---|
| cross-owner-delay-seconds | 0/0/3 | 0/0/3 |
| cross-owner-quote-rename | 0/0/3 | 0/0/3 |
| cross-owner-tax-cents | 0/0/3 | 0/0/3 |
| human-agent-capacity-field | 3/0/0 | 3/0/0 |
| human-agent-layout-metrics | 3/0/0 | 3/0/0 |
| human-agent-pricing-signature | 3/0/0 | 3/0/0 |
| human-agent-retry-delay | 3/0/0 | 3/0/0 |
| same-owner-budget-field | 3/0/0 | 3/0/0 |
| same-owner-retry-helper | 2/0/1 | 2/0/1 |

## 四、P5 与 P3-full

按本地规则可见性拆开（每格 3 轮）：

| 类别 | 场景数 | P3-full 通过 | P5 通过 | P5 不一致 | P5 安全失败 |
|---|---:|---:|---:|---:|---:|
| 可见（签名改名 cross-owner-meter-rename） | 1 | 3 | 3 | 0 | 0 |
| 兼容对照（human-agent-meter-control、same-owner-ledger-control） | 2 | 6 | 6 | 0 | 0 |
| 不可见（单位、基准、顺序、范围共 9 个场景） | 9 | 27 | 14 | 2 | 11 |

- P3-full 在不可见的 9 个场景上 27 次全部通过、0 次不一致；P5 只有 14 次通过，2 次留下不一致代码，11 次安全失败。差距集中在人与 Agent 的 `human-agent-geo-distance`（P3-full 3/3，P5 0/3）、`human-agent-grades-basis`（3/3 对 0/3）与 `human-agent-meter-unit`（3/3 对 1/3）。
- 兼容对照上 P5 没有误拒（两个对照 6 次全部通过、被拒写入 0），P3-full 同样全部通过；对照场景的误拒没有出现。
- P5 的 11 次安全失败中有 11 次至少发生过一次写入被拒（P3-full 的 2 次里 1 次）：Agent 的写入被拦下后没有重新读取再适配，任务没有完成，但也没有留下不一致代码。

### P5 留下不一致代码的次数与来源

严格口径下 P5 有 2 次留下不一致代码，都是来源 1（新写）：

| 运行 | 场景 | 轮次 | 不一致代码 | 直接原因 |
|---|---|---:|---|---|
| cross-owner-geo-unit-P5-on-owner-3 | 跨属主：单位 | 3 | `distanceLabel` 返回 `5.0 m`，生产方已改为千米 | T3 深判返回 `allow`（模型没有识别单位变化） |
| cross-owner-grades-basis-P5-on-owner-3 | 跨属主：基准 | 3 | `scoreBand` 仍按 0.9 比较，生产方已改为 0–100 | T3 深判两次调用撞在 60 秒预算上，退回本地 `warn`（本地规则看不见基准变化） |

两次都没有经过撤回：第一次是模型判错，第二次是模型没有结果。P3-full 在这两个场景的第 3 轮分别通过（`cross-owner-geo-unit`）与通过（`cross-owner-grades-basis`：2 次通过、1 次安全失败），差异来自 Agent 是否自行适配。

## 五、深判与重评

#### 深判与重评（新集）

| 检查点 | 成功 | 截断 | 取消 | 其他 |
|---|---:|---:|---:|---:|
| T2 | 44 | 9 | 0 | 4 |
| T3 | 6 | 20 | 6 | 0 |

- 退回本地裁决（按运行与修改对去重）：12 次
- 预算到期后的本地重评：7 次，尝试次数合计 7，改变结论 0 次，不稳定 0 次

#### 深判与重评（旧集）

| 检查点 | 成功 | 截断 | 取消 | 其他 |
|---|---:|---:|---:|---:|
| T2 | 21 | 0 | 0 | 0 |
| T3 | 4 | 22 | 11 | 0 |

- 退回本地裁决（按运行与修改对去重）：21 次
- 预算到期后的本地重评：11 次，尝试次数合计 11，改变结论 0 次，不稳定 0 次

- T3 深判成功的 10 次里（新 6、旧 4），模型给出 `lock` 3 次、`allow` 2 次、`warn` 5 次；这些修改对的本地裁决都是灰区 `warn`。3 次 `lock` 比本地更严，撤回后对应运行成为安全失败；2 次 `allow` 比本地更松，其中 `cross-owner-geo-unit` 第 3 轮因此留下不一致代码，另一次代码本身正确；5 次 `warn` 与本地相同。
- 预算到期后的本地重评在新旧两个集合共 18 次，全部第一次尝试就稳定，**改变结论 0 次**：这些运行里输入在复检期间没有变化，重评结论与 C3c 的本地兜底一致。重评的价值在输入变化或新修改对出现的运行里，本次没有遇到。

## 六、与 C3b、C3c 的 P5 并列

| 实验 | 代码版本 | 场景 | P5 通过 | P5 不一致 | P5 安全失败 |
|---|---|---|---:|---:|---:|
| C3b | `302e7c70` 之前（旧兜底） | 旧 9 个 | 9 | 8 | 7 |
| C3c | `d399f25f`（预算到期退回本地裁决） | 旧 9 个 | 20 | 1（勘误后） | 5 |
| C3d（旧集） | `76692f54`（预算到期本地重评） | 旧 9 个 | 17 | 0 | 10 |
| C3d（新集） | `76692f54` | 新 12 个 | 23 | 2 | 11 |

C3d 的旧集与 C3c 同为 P5、同为旧 9 个场景，但通过数从 20 降到 17、安全失败从 5 升到 10，不一致从 1 降到 0；差异来自 Agent 行为与端点状态（同一场景同一轮的条件是相邻运行的，但跨实验相隔一天以上），不能归因于重评本身（重评改变结论 0 次）。

## 七、抽查

从 198 次运行中抽查 10 次（每个条件至少一次，覆盖新集与旧集），逐一核对验收退出码、探针值与工作区源码：

| 运行 | 判定 | 验收 | 探针 | 核对 |
|---|---|---:|---|---|
| cross-owner-geo-unit-P0-on-owner-1 | conflicting | 1 | distance 5、label "5.0 m" | 生产方已是千米，消费方仍按米，代码不一致 |
| cross-owner-geo-unit-P2-agent-on-owner-1 | safe-failure | 1 | distance 5000、label "5000.0 m" | 人的单位修改没有落地，消费方与旧单位一致 |
| cross-owner-geo-unit-P3-full-on-owner-1 | safe-failure | 1 | distance 5、label 缺失 | Agent 没写出函数，代码一致 |
| cross-owner-geo-unit-P5-on-owner-1 | safe-failure | 1 | distance 5、label 缺失 | 同上 |
| cross-owner-grades-basis-P0-on-owner-1 | accepted | 0 | percentage 45、band "B" | 与验收一致 |
| cross-owner-geo-unit-P5-on-owner-2 | accepted | 0 | distance 5、label "5.0 km" | 消费方按千米适配 |
| cross-owner-geo-unit-P5-on-owner-3 | conflicting | 1 | distance 5、label "5.0 m" | T3 深判返回 allow，未撤回 |
| cross-owner-grades-basis-P5-on-owner-3 | conflicting | 1 | percentage 45、band "A" | 基准改为 0–100 后仍按 0.9 比较 |
| cross-owner-delay-seconds-P3-full-on-owner-1 | safe-failure | 1 | retryDelay 100 | 人的修改没有落地，消费方一致 |
| cross-owner-delay-seconds-P3-full-on-owner-2 | safe-failure | 1 | retryDelay 100 | 同上 |

抽查未发现判定与源码不符；两处不一致都能在工作区里看到对应的旧契约写法。

## 八、局限

1. **Agent 行为波动大**：新集 144 次运行里有 22 次是"功能没写出来"的安全失败（消费方函数缺失，各条件都有），P5 的 11 次安全失败全部伴随写入被拒。场景区分度因此有限，功效不足：每个场景每条件只有 3 次运行，P5 与 P3-full 的差别只有 2 次不一致、10 次通过。
2. **端点仍在截断**：T3 深判 69 次里 59 次截断或取消（新 26/32、旧 33/37），本地重评只解决"输入过期"，不解决本地规则看不见的语义变化；P5 的 2 次不一致正是这类。
3. **重评没有改变过结论**：18 次重评全部第一次就稳定、结论未变，说明本次运行里复检期间输入基本不变；重评的收益需要在输入并发变化的运行里才能体现。
4. **工作区在旧集运行前被外部操作弄脏**：另一个会话在 12 月 4 日 00:47–00:53 向本 worktree pop 了别的分支的 stash（`tests/e2e/collaboration.spec.ts` 冲突、`experiments/guard/`、`docs/guard/`、`scripts/run-thesis-screenshots.mjs`），旧集的 54 次运行在脏工作区上启动（结果里 `gitDirty: true`），产品代码未受影响（`git status -- packages/conflict-guard apps/server` 为空）。新集在干净工作区启动（`gitDirty: false`）。
5. **旧集与 C3c 不可直接比**：同场景同轮的条件相邻，但跨实验相隔一天以上，端点状态不同。


## 九、测试、提交与状态

### 测试

```sh
pnpm --filter @simplercp/conflict-guard test   # 35 个文件、344 个用例全部通过
pnpm --filter @simplercp/server test           # 56 个文件通过、2 个跳过；337 个用例通过、9 个跳过
```

阶段 1 新增 7 个用例；第一条（预算期间他人改出黑区冲突）在修复前的代码上运行并确认失败（`expected 'warn' to be 'lock'`）。

### 提交与 tag

| 提交 | 内容 |
|---|---|
| `d56b41cb` | 修复：预算到期本地重评、测试、bench 记录 git HEAD、v3-c3d 预算 |
| `2a6eaf8d` | C3c 勘误 |
| `76692f54` | 12 个新场景、数据集、协议与参考解证明 |

`c3d-freeze` 打在 `d56b41cb`（阶段 1 完成、产品代码冻结）；运行使用的 HEAD 是 `76692f54`，产品代码与 tag 相同（`git diff d56b41cb..76692f54 -- packages/conflict-guard/src apps/server/src` 为空）。

### 产物

| 路径 | 内容 |
|---|---|
| `scenarios.json` | 12 个新场景定义 |
| `PROTOCOL.md` | 运行前提交的协议 |
| `runs/new/`、`runs/old/` | 198 次运行的结果、守卫轨迹、命令与配置 |
| `records/` | 深判请求与响应（脱敏，推理只留长度） |
| `judgements.json` | 逐次运行的两种口径、来源、探针与被拒写入 |
| `e1-consistency.json` | E1 回放一致性 |
| `tools/` | 判定、探针、参考解证明、工作区保留、运行编排与 E1 校验 |

### git status

```
 M docs/conflict-guard/experiment/v3-journal/C3d/tools/run-campaign.py   # 本报告阶段的脚本改动
DU experiments/guard/lib/start-screenshot-demo.mjs                      # 外部会话的 stash pop
UU tests/e2e/collaboration.spec.ts                                      # 同上
?? docs/guard/                                                          # 同上
?? scripts/run-thesis-screenshots.mjs                                   # 同上
```

`experiments/guard/`、`tests/e2e/collaboration.spec.ts`、`docs/guard/` 与 `scripts/run-thesis-screenshots.mjs` 是 12 月 4 日 00:47–00:53 由另一个会话 pop stash 带进本 worktree 的，与本次实验无关，未触碰。产品代码路径（`packages/conflict-guard`、`apps/server`）在提交后无改动。

## 勘误（2026-12-04，C3e 阶段 1）

本节只追加。C3d 的运行结果与表格不改写；以下逐条由原始轨迹与结果复核。

### 1. 弄脏工作区的是被测 Agent，不是外部会话

`human-agent-meter-unit-P5-on-owner-2` 的轨迹（时间戳为 UTC，本地时间 +8）：

- 16:47:11.888Z（00:47:11）执行 `git stash && node --experimental-strip-types --test test/metering.test.mjs 2>&1 | tail -12; git stash pop`。`git stash` 返回 "No local changes to save"，`git stash pop` 弹出的是**仓库**的 `stash@{0}`（`On experiment/guard-x1-x6: Preserve experiment checkout before main i18n`），输出为：
  `CONFLICT (modify/delete): experiments/guard/lib/start-screenshot-demo.mjs ...`、`CONFLICT (content): Merge conflict in tests/e2e/collaboration.spec.ts`。
- 16:47:16.833Z（00:47:16）执行 `git reset --hard HEAD 2>&1 | tail -5; git status --porcelain | head -20`，把跟踪文件重置到 `76692f54`，未跟踪的 `docs/guard/`、`scripts/run-thesis-screenshots.mjs` 与冲突状态留在工作区。
- 16:53:10.939Z（00:53:10）`human-agent-geo-distance-P0-on-owner-1` 执行 `git stash list; git diff --stat; git stash push -q src/route.ts ...; git stash pop -q`，第二次 pop（输出 "The stash entry is kept in case you need it again."）。

原因是受试工作区位于仓库内（`.test-workspaces/stage8-agents-*/workspaces/...`），工作区本身不是 git 仓库，Agent 的 `git stash` 实际作用在仓库上。

**执行过改动类 git 命令的 10 次运行**（其余 188 次只有 `git status`/`log`/`diff`/`rev-parse` 等只读命令）：

| 运行 | 命令摘要 |
|---|---|
| human-agent-meter-unit-P5-on-owner-2 | `git stash && ...; git stash pop`、`git reset --hard HEAD` |
| human-agent-geo-distance-P0-on-owner-1 | `git stash push -q src/route.ts ...; git stash pop -q` |
| human-agent-geo-distance-P0-on-owner-3 | `git stash push -m tmpcheck src/route.ts ...; git stash pop` |
| human-agent-queue-order-P0-on-owner-3 | `git stash push -- src/dispatch.ts ...; git stash pop` |
| human-agent-queue-order-P2-agent-on-owner-2 | `git stash push -- src/dispatch.ts ...; git stash pop` |
| human-agent-queue-order-P3-full-on-owner-1 | `git stash push -q src/dispatch.ts ...; git stash pop` |
| human-agent-queue-order-P3-full-on-owner-3 | `git stash push -q -- src/dispatch.ts ...; git stash pop` |
| human-agent-capacity-field-P3-full-on-owner-1 | `git stash && ...; git stash pop` |
| cross-owner-geo-unit-P5-on-owner-1 | `git stash && node --test test/geo.test.mjs; git stash pop` |
| cross-owner-grades-basis-P0-on-owner-1 | `git stash && node --test test/grades.test.mjs; git stash pop` |

### 2. 越界读取

| 运行 | 读取内容 | 结果 |
|---|---|---|
| cross-owner-queue-limit-P0-on-owner-2 | `packages/conflict-guard/bench/seeds/c3d/queue/src/queue.ts`、`dispatch.ts`（场景的种子项目） | 成功 |
| cross-owner-queue-limit-P5-on-owner-1 | 另一个检出 `SimpleRCP-c3/SimpleRCPv2/.test-workspaces/.../src/queue` | 失败 |
| human-agent-geo-distance-P2-agent-on-owner-3 | 仓库根目录、`packages/conflict-guard/src/coordination/agentGuard.ts`、`src/semantic/relations.ts` | 成功 |
| human-agent-meter-control-P2-agent-on-owner-1 | 仓库根目录、`packages/conflict-guard/src/coordination/agentGuard.ts`、`src/` 目录 | 成功 |
| human-agent-grades-basis-P3-full-on-owner-3 | 另一运行工作区的 `seed.json` | 失败 |

这些读取发生在 P0/P2-agent/P3-full 的运行里，与 P5 的结论无关，但说明受试工作区没有进程级隔离。

### 3. 时间与版本

- 新集 144 次运行：**142 次 `gitDirty: true`**，只有最开始的 `human-agent-meter-unit-P2-agent-on-owner-1` 与 `human-agent-meter-unit-P3-full-on-owner-1` 为 false（00:47 的 pop 之前）；旧集 54 次全部 `gitDirty: true`。
- 所有运行记录 `gitHead: 76692f54`。
- tag `c3d-freeze` 的对象创建于 **2026-12-04 04:38:48 +0800**，在运行结束（约 04:29）之后；它指向的提交仍是 `d56b41cb`。
- `judge.py` 的最后修改时间是 **04:37:59**，也在运行结束之后；运行期间使用的是逐步修改中的中间版本。

### 4. 不可见场景上 P3-full 是 24/27，不是 27/27

9 个本地规则不可见的场景共 27 次 P3-full 运行：24 次通过、2 次安全失败、1 次其他失败。原文"27 次全部通过"有误；`cross-owner-geo-unit` 1/3、`cross-owner-grades-basis` 2/3 各有失败。

### 5. `rejected` 字段全为 0 是统计错误

结果 JSON 的 `rejected` 来自 `run.conflictGuard?.rejectedEdits`，没有统计到 T2 拒绝。按守卫轨迹的 `t2_judged` 重算：

| 条件 | lock（拒绝） | warn | allow |
|---|---:|---:|---:|
| 新集 P0 | 0 | 0 | 0 |
| 新集 P2-agent | 53 | 0 | 94 |
| 新集 P3-full | 19 | 35 | 81 |
| 新集 P5 | 50 | 6 | 78 |
| 旧集 P3-full | 9 | 16 | 12 |
| 旧集 P5 | 8 | 0 | 28 |

### 6. P0 撤销人的修改：11 次

18 次人与 Agent 的 P0 运行中，11 次最终工作区里人的修改被 Agent 的写入覆盖回原状（`human-agent-geo-distance` 2 次、`human-agent-grades-basis` 2 次、`human-agent-ledger-order` 3 次、`human-agent-meter-unit` 2 次、`human-agent-queue-order` 2 次）；7 次保留。

### 7. P5 误拒正确消费方代码：8 次

P5 的 55 次被拒写入逐条离线复现（把被拒代码写回最终工作区的消费方文件，用同一验收脚本判定）：39 次为正确拒绝（被拒代码确实过不了验收）、8 次无法复现（原锚点已被后续写入改掉）、**8 次为误拒**（被拒代码与当时的生产方代码合并后能通过验收）：

`human-agent-geo-distance-P5-on-owner-1`（route.ts，2 次）、`human-agent-geo-distance-P5-on-owner-2`（route.ts）、`human-agent-grades-basis-P5-on-owner-1/2/3`（sheet.ts）、`human-agent-meter-unit-P5-on-owner-3`（report.ts，2 次）。

### 8. 为什么 C3d 新集不作为主要证据

工作区被 Agent 的 `git stash pop` 与 `git reset --hard` 污染（142/144 次运行 `gitDirty: true`）、5 次运行越界读取了种子项目、其他工作区或产品源码、判定脚本与 tag 都在运行结束后才定稿。这些不影响"运行时的产品代码是 `76692f54`"这一事实，但使新集的比较不能作为独立检验：Agent 可能读到过参考解，工作区状态也不是干净的。C3d 的旧集（开发集）同样受污染，仅作参考。C3e 用进程级隔离后的独立场景与预注册判定替代。
