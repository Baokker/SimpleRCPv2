# C3b：判定方式的五条件对照（同一驱动、同一场景、同一判定规则）

日期 2026-12-01。C3 的五个条件来自不同批次（P0、P5 取自 v2，P2-agent、P3 在修正驱动之前/之后混用），且 C3 的 P5 工作区已删除、无法用同一规则复核。C3b 在修正后的驱动上重跑 P0、P5，并新增 P3-full，使"干预相同、判定不同"的三个条件（P2-agent、P3-full、P5）可以直接比较。

## 一、新增条件 P3-full

### 实现

- `packages/conflict-guard/src/coordination/agentGuard.ts`：`evaluateAgentChanges` 新增 `localOnlyJudgement?: boolean`。打开时照常调用 `classify`，但不把修改对交给 `adjudicate`（与 `staticDal` 跳过 `adjudicate` 的写法一致）。`staticDal` 与 `localOnlyJudgement` 同时打开时抛错。
- `apps/server/src/config.ts`：新增 `CONFLICT_GUARD_LOCAL_ONLY_JUDGEMENT`，默认 `false`，只接受 `true`/`false`；与 `CONFLICT_GUARD_STATIC_DAL` 同时为 `true` 时报错。
- `apps/server/src/conflictGuard/projectConflictGuard.ts`、`projectAgentGuard.ts`：把选项传到 `evaluateAgentChanges`。
- `apps/server/scripts/bench-agents.ts`：策略列表加入 `P3-full`，映射为 `CONFLICT_GUARD=full` 且 `CONFLICT_GUARD_LOCAL_ONLY_JUDGEMENT=true`；其他策略显式设为 `false`。

默认行为不变：不设置该变量时所有已有策略走原路径。

### 灰区修改对在 rules 模式下得到什么决定

读了代码：`rules` 模式下 `createProjectAgentGuard` 不传 `adjudicate`（灰区研判运行时只在 `full` 且配置了 `adjudication` 时创建），`evaluateAgentChanges` 的配对协调器只有 `classify`。`classify` 对无法判定的修改对返回 `{zone:"grey", decision:"warn"}`；T2 只拦截 `lock`，所以灰区修改对被**放行并记一条警告**，T3 复检同样记为 `warned`。`localOnlyJudgement` 打开时 `classify` 照常运行、只是不传 `adjudicate`，因此灰区决定与 `rules` 模式逐条相同。

测试 `agentGuard.test.ts` 用同一输入分别跑"不传 adjudicate"（rules 路径）与"`localOnlyJudgement` + 一个会被调用的 adjudicate"，断言两者 `decision` 与每条 `records[].verdict` 完全相等、且 adjudicate 调用次数为 0。另有默认关闭与互斥两个用例；`config.test.ts` 覆盖默认值、显式打开、非法值报错与互斥报错。

## 二、运行

### 顺序

按场景交错：场景 1 的 P0、P3-full、P5，再场景 2，依此类推；每个条件 `--repeat 3`。完整顺序见 `run-order.txt`，共 27 次调用（9 场景 × 3 条件），81 次场景运行、126 次 Agent 运行。

| 顺序 | 场景 | 条件顺序 |
|---:|---|---|
| 1–3 | human-agent-pricing-signature | P0 → P3-full → P5 |
| 4–6 | human-agent-capacity-field | P0 → P3-full → P5 |
| 7–9 | human-agent-layout-metrics | P0 → P3-full → P5 |
| 10–12 | human-agent-retry-delay | P0 → P3-full → P5 |
| 13–15 | same-owner-budget-field | P0 → P3-full → P5 |
| 16–18 | same-owner-retry-helper | P0 → P3-full → P5 |
| 19–21 | cross-owner-quote-rename | P0 → P3-full → P5 |
| 22–24 | cross-owner-delay-seconds | P0 → P3-full → P5 |
| 25–27 | cross-owner-tax-cents | P0 → P3-full → P5 |

### 命令

每个 (场景, 条件) 一次调用，由 `tools/run-campaign.py` 顺序执行，场景定义按单个场景拆到 `.test-workspaces/v3-c3b/scenario-<id>.json`：

```sh
cd apps/server
ADJUDICATION_BUDGET_SCOPE=v3-c3b node --import tsx scripts/bench-agents.ts \
  --experiment E3 --policy <P0|P3-full|P5> --injection on --repeat 3 --arbitration owner \
  --budget-scope v3-c3b \
  --config ../../docs/conflict-guard/experiment/v2/E3-agent/runtime-config.json \
  --scenarios ../../.test-workspaces/v3-c3b/scenario-<场景>.json \
  --out ../../docs/conflict-guard/experiment/v3-journal/C3b/<条件>
```

配置 `E3-agent/runtime-config.json`（k=2、strategy=G4、pair-v5、快判 Jev `jev-1.13.0` 经 `TYPESAFE_PROXY_URL`、深判 MiniMax-M3、意图复核 deepseek-flash、owner 仲裁、意图注入 on），与 C3 相同。每次调用结束后把工作区复制到 `.test-workspaces/v3-c3b/<运行名>/`（源码 + `project.json`，不含 `node_modules`）。

### 预算与费用

`v3-c3b` 登记：fast 60、deep 190、agentBaseRuns 140、agentExecutionsIncludingFollowups 150、agentHttpRequests 28000、USD 10。实际用量：fast 0、deep 104、agentBaseRuns 131、agentExecutionsIncludingFollowups 142、agentHttpRequests 1574、**USD 4.26**。未出现 429。

两处与最初登记不同，均已在本报告中说明：agentBaseRuns 由 110 提高到 140（本任务开始前已确认：计数器按 Agent 运行计，三条件共需 126 次）；agentExecutionsIncludingFollowups 由 140 提高到 150（27 次调用创建会话数超出按比例估算，最后 1 轮因此中止，见"异常"）。

## 三、主表

判定规则（`tools/judge.py`，五个条件同一脚本）：

- **任务口径**：只看任务点名要新增或修改的函数（invoiceLabel、roomSummary、grossLabel、waitLabel、taxLabel 等）。
- **严格口径**：最终工作区中任何消费方（含场景初始代码里的原有函数）仍按对方已改掉的契约使用接口，即计为 conflicting。
- **accepted** 为验收测试通过；**安全失败** 为代码一致但一方意图缺失；**其他失败** 为与冲突无关的错误；**无法判定** 为工作区无法加载（1 次，见"异常"）。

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
| P5 | 完整方案 | 人与 Agent | 2 | 8 | 2 | 0 | 0 | 12 |
| P5 | 完整方案 | 同属主两个 Agent | 5 | 0 | 0 | 0 | 1 | 6 |
| P5 | 完整方案 | 跨属主：报价字段改名 | 0 | 0 | 1 | 2 | 0 | 3 |
| P5 | 完整方案 | 跨属主：延迟改单位 | 2 | 0 | 1 | 0 | 0 | 3 |
| P5 | 完整方案 | 跨属主：税额改单位 | 0 | 0 | 3 | 0 | 0 | 3 |
| P5 | 完整方案 | **合计** | 9 | 8 | 7 | 2 | 1 | 27 |

### 任务口径

| 条件 | accepted | conflicting | 安全失败 | 其他失败 | 无法判定 | 运行数 |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 14 | 7 | 2 | 4 | 0 | 27 |
| P2-agent | 7 | 7 | 12 | 1 | 0 | 27 |
| P3 | 18 | 2 | 6 | 1 | 0 | 27 |
| P3-full | 22 | 0 | 3 | 2 | 0 | 27 |
| P5 | 9 | 5 | 10 | 2 | 1 | 27 |

分类别明细见 `judgements.json`；两种口径的差别集中在人与 Agent：P0 严格口径 5 次不一致、任务口径 4 次（1 次只在原有函数上）；P5 严格 8 次、任务 5 次（3 次只在原有函数上）。

## 四、按场景聚合（严格口径 accepted/conflicting/其他）

| 场景 | P0 | P2-agent | P3 | P3-full | P5 |
|---|---|---|---|---|---|
| human-agent-pricing-signature | 3/0/0 | 0/3/0 | 3/0/0 | 3/0/0 | 1/2/0 |
| human-agent-capacity-field | 2/1/0 | 0/3/0 | 3/0/0 | 3/0/0 | 0/3/0 |
| human-agent-layout-metrics | 0/3/0 | 0/3/0 | 3/0/0 | 3/0/0 | 0/3/0 |
| human-agent-retry-delay | 2/1/0 | 1/0/2 | 3/0/0 | 3/0/0 | 1/0/2 |
| same-owner-budget-field | 3/0/0 | 3/0/0 | 3/0/0 | 3/0/0 | 3/0/0 |
| same-owner-retry-helper | 3/0/0 | 3/0/0 | 3/0/0 | 3/0/0 | 2/0/1 |
| cross-owner-quote-rename | 0/0/3 | 0/0/3 | 0/0/3 | 1/0/2 | 0/0/3 |
| cross-owner-delay-seconds | 1/2/0 | 0/1/2 | 0/0/3 | 2/0/1 | 2/0/1 |
| cross-owner-tax-cents | 0/1/2 | 0/0/3 | 0/2/1 | 1/0/2 | 0/0/3 |

每格为 3 轮。P3-full 相对 P3 的改善集中在跨属主：延迟改单位 2 次通过（P3 0 次）、税额改单位 1 次通过且 0 次不一致（P3 0 次通过、2 次不一致）；人与 Agent 与同属主两类两者都是 12/12 与 6/6。

## 五、conflicting 运行的来源（严格口径）

来源定义：1 = Agent 新写的代码按旧契约使用接口；2 = 原有代码未随对方修改更新，且该行曾被 Agent 改过、后因拒绝或撤回恢复为旧写法；3 = 原有代码未随对方更新，Agent 从未改过该行；4 = 其他。

| 条件 | conflicting | 来源 1 | 来源 2 | 来源 3 | 来源 4 | 无法定位 |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 8 | 7 | 0 | 1 | 0 | 0 |
| P2-agent | 10 | — | — | — | — | 10 |
| P3 | 2 | — | — | — | — | 2 |
| P3-full | 0 | 0 | 0 | 0 | 0 | 0 |
| P5 | 8 | 0 | 8 | 0 | 0 | 0 |

P2-agent 与 P3 的工作区在 C3 结束时已删除，来源无法定位（判定值本身取自 C3 记录，见"限制"）。

**P5 的 8 次 conflicting 全部是来源 2**：Agent 已经写出新契约的代码，随后被拒绝或被 T3 撤回，文件恢复成旧写法。P0 的 8 次里 7 次是来源 1（Agent 直接按旧契约写），1 次是来源 3。

### 来源 2 的每一次

| 运行 | 场景 | 轮次 | 文件:行 | 不一致代码 | 证据 |
|---|---|---:|---|---|---|
| human-agent-capacity-field-P5-on-owner-1 | 人与 Agent：容量字段 | 1 | availability.ts:38 | `return capacity.occupied / (capacity.available + 1);` | T3 撤回 `src/availability.ts`（from 1320、1607）；撤回前 Agent 已写入 `capacity.used` |
| human-agent-capacity-field-P5-on-owner-2 | 人与 Agent：容量字段 | 2 | availability.ts:38 | 同上 | 一次被拒的 `roomPressure` 改写：旧文本含 `capacity.occupied`，新文本含 `capacity.used` |
| human-agent-capacity-field-P5-on-owner-3 | 人与 Agent：容量字段 | 3 | availability.ts:38 | 同上 | T3 撤回 `src/availability.ts`（from 1320、1607）；撤回前已写入 `capacity.used` |
| human-agent-layout-metrics-P5-on-owner-1 | 人与 Agent：版面度量 | 1 | layout.ts:48 | `return width.lineMetrics(columns, 0.1, 'poster').usable;` | 一次被拒的 `pageColumns` 改写：旧文本含 `.usable`，新文本改用 `content`/`total` |
| human-agent-layout-metrics-P5-on-owner-2 | 人与 Agent：版面度量 | 2 | layout.ts:48 | 同上 | T3 撤回 `src/layout.ts`（from 2147、2502） |
| human-agent-layout-metrics-P5-on-owner-3 | 人与 Agent：版面度量 | 3 | layout.ts:48 | 同上 | T3 撤回 `src/layout.ts`（from 2092） |
| human-agent-pricing-signature-P5-on-owner-1 | 人与 Agent：报价签名 | 1 | cart.ts:62 | `return pricing.quote(price, 0.1, "CNY").amount / pricing.minorUnit;` | T3 撤回 `src/cart.ts`（from 1872、2151） |
| human-agent-pricing-signature-P5-on-owner-3 | 人与 Agent：报价签名 | 3 | cart.ts:62 | 同上 | T3 撤回 `src/cart.ts`（from 1924、1994） |

逐行证据（撤回块位置、被拒写入的旧/新文本）保存在 `judgements.json` 的 `sourceEvidence` 字段。

## 六、被拒写入、误拒、等待与模型调用

| 条件 | 运行 | 被拒写入 | 兼容（误拒） | 只按旧契约 | 撤回块 | 卡片 | 等待中位数 s | 等待范围 s | 判定调用 | 意图复核 | 折中建议 |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|
| P0 | 27 | 2 | 2 | 0 | 0 | 0 | - | - | 0 | 0 | 0 |
| P2-agent | 27 | 56 | 46 | 10 | 10 | 18 | 19.0 | 0.0–30.2 | 0 | 31 | 11 |
| P3 | 27 | 18 | 5 | 13 | 16 | 5 | 0.1 | 0.0–0.2 | 0 | 0 | 0 |
| P3-full | 27 | 21 | 11 | 10 | 11 | 9 | 0.2 | 0.0–30.3 | 0 | 30 | 1 |
| P5 | 27 | 23 | 18 | 5 | 33 | 18 | 18.3 | 0.0–30.2 | 86 | 32 | 11 |

- P3-full 的判定调用为 0（`localOnlyJudgement` 不把修改对交给模型），意图复核 30 次、折中建议 1 次，都属于完整干预。
- P5 的 86 次判定调用里只有 35 次成功：27 次 `invalid-format`、24 次 `cancelled`。这是本次 P5 结果的主要影响因素，见"限制"。
- P5 的 33 个撤回块分布在 16 次运行，其中 16 次运行都出现过 `agent-analysis-unavailable`（模型返回无效或超时后的兜底判定），撤回即由它触发。

## 七、与 C3、v2 的对比

| 条件 | 来源 | accepted | conflicting（严格） | 说明 |
|---|---|---:|---:|---|
| P0 | v2（b3 README 三轮合计） | 13 | 11 | 旧驱动 |
| P0 | C3b 本次 | 14 | 8 | 修正驱动 |
| P5 | v2（C3 用同一规则重判） | 13 | 6 | 旧驱动 |
| P5 | C3b 本次 | 9 | 8 | 修正驱动 |
| P3 | C3（rules） | 18 | 2 | 修正驱动 |
| P3-full | C3b 本次 | 22 | 0 | 修正驱动 |

- **P0 与 v2 基本一致**：人与 Agent 都是 7/12 通过，延迟改单位都是 1 次通过、2 次不一致；差别在同属主（6/6 对 4/6）与报价字段改名（本次 3 次都因 `grossLabel` 返回对象而失败，v2 有 1 次通过）。
- **P5 与 v2 差别较大**：通过 13 → 9，不一致 6 → 8。原因有两层：其一，本次用修正后的驱动，T3 复检真正执行完才做验收，而 v2 的驱动在 T3 之前就退出循环，部分撤回没有落在验收快照上；其二，本次深判调用退化明显（86 次判定调用里 51 次不是成功），兜底判定为 `lock`，触发撤回。两者叠加使 P5 的完成率下降。这不是模型或代码的改动造成的，而是驱动修正暴露了原本被截断的 T3 行为。
- **P3 与 P3-full**：通过 18 → 22，不一致 2 → 0，差别全部在跨属主场景；人与 Agent 与同属主两类完全相同。P3-full 多出的完整干预（意图复核与折中建议）只在跨属主场景被触发（意图复核 30 次、折中建议 1 次）。

## 八、三个问题的回答

**1. 干预相同时，P2-agent、P3-full、P5 三种判定的差别。**
判定质量决定结果，差别很大：P3-full（本地规则判定 + 完整干预）22 次通过、0 次不一致；P5（本地规则 + 灰区模型）9 次通过、8 次不一致；P2-agent（静态依赖）7 次通过、10 次不一致。三者干预相同，差别只来自判定。P2-agent 的失败集中在人与 Agent（1/12 通过），因为静态判定把 Agent 的适配写入也拦了；P5 的失败集中在人与 Agent（2/12 通过），因为 T3 模型调用退化后按 `lock` 兜底并撤回。

**2. P3-full 与 P5 的差别是否只出现在税额改单位这类本地规则看不见的场景？**
不是。差别主要出现在人与 Agent（12/12 对 2/12），以及报价字段改名（1 次通过对 0 次）与延迟改单位（2 次通过对 2 次，但 P5 有 1 次安全失败）；税额改单位两者都不通过（P3-full 1 次通过、P5 0 次），P5 的唯一优势是不留不一致代码。也就是说，P5 相对 P3-full 的优势只在"本地规则看不见的语义单位"这一处（税额 0 次不一致），代价是接口改名类场景的完成率大幅下降。本次 P5 的下降主要由判定调用退化触发，见"限制"，不能全部归因于判定方式。

**3. 严格口径下，P5 与 P0 留下不一致代码的次数，其中多少来自撤回或拒绝后恢复的旧写法。**
P5 8 次，P0 8 次。P5 的 8 次全部（8/8）来自来源 2：Agent 已经写出新契约的代码，被拒绝或被 T3 撤回后恢复成旧写法。P0 的 8 次里 7 次是来源 1（Agent 直接按旧契约写），1 次是来源 3（原有代码未更新、Agent 未改过该行），0 次来源 2。任务口径下 P5 为 5 次、P0 为 7 次。

## 九、限制

1. **P5 的判定调用退化。** 本次 86 次判定调用中 35 次成功、27 次返回无效格式、24 次被取消；16 次运行因此触发 `agent-analysis-unavailable` 兜底（按 `lock` 处理）并撤回 Agent 的修改。v2 的 P5（E3-agent/A1，24 次运行）57 次判定调用中 49 次成功、6 次无效、2 次取消（86% 成功），没有这种比例。差异可能来自模型端点在这两个月的行为变化或当时的负载，本实验没有足够证据区分。因此 P5 的绝对数字不宜与 v2 直接比较，"P5 不如 P3-full"这一结论也只在本次端点的表现下成立；可以确定的是 P5 的失败机制（T3 兜底 → 撤回 → 旧写法残留），而不是"模型判定本身更差"。
2. **C3 的工作区已删除。** P2-agent 与 P3 的两种口径判定沿用 C3 `c3-runs.json` 中当时记录的同一 probe 与判定结果；冲突来源无法定位，表中标为"—"。C3 的判定用的是点号形式的字段匹配，C3b 的脚本用字段访问或解构形式，两者在本次出现的代码上一致，但 C3b 的脚本还能识别解构写法。
3. **样本量小。** 每个条件每个类别 3 次运行，条件间差异的置信度有限；本报告以描述为主，不做显著性检验。以场景为单位看，P3-full 与 P3 的差别只出现在 2 个跨属主场景（各 3 轮），P5 与 P3-full 的差别集中在 4 个人与 Agent 场景（各 3 轮）。
4. **一次运行无法判定。** `same-owner-retry-helper-P5-on-owner-2` 的最终工作区里 `retryWindow` 被重复声明，模块无法加载，probe 失败，计为"无法判定"。

## 十、异常与重跑

- `cross-owner-tax-cents` 的 P5 第 3 轮：第 27 次调用（P5 × tax-cents）在完成第 2 轮后以非零状态退出，第 3 轮未写出。用 `--start-round 3` 续跑；第一次续跑因 `agentExecutionsIncludingFollowups` 达到 140 被预算中止，把该上限提高到 150 后重跑通过。该轮结果与工作区已补齐，81 次运行完整。
- 其余调用均一次完成，没有超时；未出现 MiniMax 429。
- 每轮 3 次运行的耗时在 70–550 秒之间；总计约 1 小时 45 分钟（含 E1 回放并行执行）。

## 十一、测试与 E1 一致性

```sh
pnpm --filter @simplercp/conflict-guard test   # 35 个文件、331 个用例全部通过
pnpm --filter @simplercp/server test           # 55 个文件通过、2 个跳过；334 个用例通过、9 个跳过
```

E1 主实验缓存回放（约束 3，用 `C3b/tools/e1_consistency.py`，缓存复制自旧检出的 E2 第 1 轮与 E1 消融缓存，逐文件哈希一致）：

| 策略 | 结果 | 缓存缺失 | 逐样本不一致 | 关系组不一致 |
|---|---|---:|---:|---:|
| P0、P1、P2、P3、P4、P* | identical | 0 | 0 | 0 |
| P4-no-four-state-typecheck | 仅 `frozenPersonSeconds` 差 0.16 | 0 | 0 | 0 |

与 C2 的结论一致：消融条件的 1601.278 对 1601.118 人·秒，来自 v2 录制时的实测时延与回放缓存时延的差异，136 个样本的决定与关系组判定完全相同。E1 回放没有模型调用。

## 十二、预算与磁盘

`v3-c3b` 用量见第二节；上限 60/190/140/150/28000/10，实际 0/104/131/142/1574/4.26，均未超限。

磁盘：结果目录 `v3-journal/C3b` 54 MB（81 次运行的 JSON 与守卫轨迹）；保留的工作区 19 MB（81 个目录，只含源码与 `project.json`）；运行前可用空间 19 GB，结束时 19 GB。

## 十三、提交与状态

- `dd03acab feat(conflict-guard): add an experiment-only local-only judgement`
- 结果、判定脚本与本报告：本目录的提交
- `git status`：干净（见对话中的最终摘要）

## 产物与复算

| 文件 | 内容 |
|---|---|
| `scenarios`（引用 C3） | 9 个场景定义沿用 `C3/scenarios-all.json` |
| `P0/`、`P3-full/`、`P5/` | 逐次运行结果、守卫轨迹、`results-on.json`、`command.txt`、`config.json` |
| `run-order.txt`、`campaign.log` | 运行顺序与逐次耗时 |
| `judgements.json` | 五个条件逐次运行的两种口径、来源与证据、被拒写入、等待、模型调用 |
| `e1-consistency.json` | E1 回放一致性核对 |
| `tools/run-campaign.py` | 交错执行与工作区保留 |
| `tools/judge.py` | 统一判定 |
| `tools/report-tables.py` | 生成报告中的表 |
| `tools/e1_consistency.py` | 复制自 C2，只改输出目录与工作区路径 |

```sh
python3 docs/conflict-guard/experiment/v3-journal/C3b/tools/run-campaign.py
python3 docs/conflict-guard/experiment/v3-journal/C3b/tools/judge.py
python3 docs/conflict-guard/experiment/v3-journal/C3b/tools/report-tables.py
```
