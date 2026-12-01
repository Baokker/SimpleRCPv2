# C3b-diag：P5 深判在 T3 大量失败的成因

日期 2026-12-02。只做诊断：不改产品逻辑、阈值、预算与提示词，不重跑 C3b。所有结论来自 C3b 与 v2 的既有轨迹、一次带记录的小规模 P5 重跑，以及用记录下来的输入直接重放 MiniMax-M3。

## 结论摘要

1. **截断是 `max_tokens` 耗尽，而且是被推理 token 耗尽。** 记录到的 6 次截断调用 `finish_reason` 全部是 `length`，`completion_tokens` 全部等于 4096（`max_tokens`），其中 `reasoning_tokens` 为 4095–4096。也就是说，自适应推理把 4096 的预算全部用完，留给 JSON 正文的空间不足，解析失败被记为 `invalid-format`。不是输入变长，也不是正文太长：关闭推理时同一输入的 completion 只有 261–492 token。
2. **取消全部来自 T3 共用的 60 秒预算。** `finish()` 为整次 T3 复检只创建一个 `AbortSignal.timeout(60_000)`，所有修改对共用；C3b 的 24 次取消全部在 59.995–60.170 秒结束，v2 的 2 次在 60.03–60.04 秒。单次调用没有独立预算。
3. **v2 少见的主因是端点的推理长度，不是修改对变多或输入变长。** 同一批 6 个场景上 C3b 的 T3 修改对反而更少（19 对 / 18 次对 21 对 / 18 次）；总量增加来自场景构成（C3b 的 3 个真实跨属主场景平均 1.89 对/次，v2 的 2 个被替换的跨属主场景平均 1.0 对/次）。输入 token 中位数 1835 对 1733，差别很小；成功调用的 completion 中位数从 1317 涨到 2594，失败调用直接顶到 4096。
4. **重跑 P5 得不到实质不同的结果。** 7 个 T3 输入直接重放 3 次，17/21 仍然截断；每个 T3 窗口只要有一个修改对截断，重试就吃掉剩余预算，下一次调用在 60 秒被取消——C3b 的 29 个 T3 窗口里 24 个第一次调用就截断，其中 21 个随后取消。这是当前代码（共用 60 秒 + `max_tokens` 4096 + 自适应推理）与当前端点下的稳定行为，不是偶发。对照 B（关闭推理）15/15 成功，但决定全部变成 `allow`（对照 A 成功时是 `warn`/`lock`），所以这不是纯工程问题，而是产品取舍。

## 一、代码路径

- `apps/server/src/conflictGuard/projectAgentGuard.ts` 的 `finish()`：`const signal = AbortSignal.timeout(60_000)`，随后 `evaluateCurrent(run, ..., "T3", signal, ...)` 把同一个信号交给 `evaluateAgentChanges`；后者的修改对循环对每个候选对调用 `beforePair(options.signal)` 和 `adjudicate(..., combined)`，`combined = AbortSignal.any([signal, options.signal])`。因此第 2 个及之后的修改对只能使用第 1 个剩余的时间。
- `packages/conflict-guard/src/adjudication/minimax.ts`：`miniMaxRequest` 在推理开启时 `max_tokens: 4096`、`thinking: {type:"adaptive"}`、`reasoning_split: true`；`parseMiniMaxResponse` 要求 `choice.finish_reason === "stop"`，否则抛 `ProviderError("invalid-format")`。所以"截断"在产品里表现为格式无效，不是显式的长度错误。
- 服务层（`service.ts`）在 `hardDeadlineMs` 内对格式失败重试一次（`provider(..., hardDeadlineMs - used, ...)`），重试与首次调用共享同一个 T3 信号。
- T2 与 T3 的推理设置不同：`runtime-config.json` 的 `t2Reasoning: false`、`t3Reasoning: true`，所以 T2 走 `thinking: disabled` + `max_tokens: 1024`，T3 走 `adaptive` + 4096。

## 二、步骤 1：离线统计（不调用模型）

数据：C3b/P5 的 27 次运行（9 场景 × 3 轮）、v2 `E3-agent/A1` 的 24 次运行（8 场景 × 3 轮）。脚本 `tools/offline-stats.py`，明细在 `offline-stats.json`。

| 指标 | C3b | v2 |
|---|---:|---:|
| 运行数 | 27 | 24 |
| T3 修改对 | 36 | 27 |
| 每次运行的 T3 修改对 | 1.33 | 1.13 |
| T3 深判调用 | 57 | 27 |
| 每次运行的 T3 深判 | 2.11 | 1.13 |
| 成功 / 截断（invalid-format）/ 取消 | 6 / 27 / 24 | 23 / 2 / 2 |
| 调用耗时中位数 / p90 / 最大（ms） | 29,423 / 45,158 / 59,663 | 18,907 / 27,080 / 44,531 |
| 每次运行的 Agent 写入数（中位数） | 2.0 | 2.0 |
| T3 输入 prompt token（成功调用中位数） | 1,835 | 1,733 |
| T3 成功调用 completion token 中位数 | 2,594 | 1,317 |

失败模式（按运行）：

| 模式 | C3b | v2 |
|---|---:|---:|
| 先截断后取消 | 19 | 2 |
| 只有取消 | 2 | 0 |
| 只有截断 | 2 | 0 |
| 无失败 | 4 | 22 |

T3 窗口（一次复检内的一组调用）：

| 指标 | C3b | v2 |
|---|---:|---:|
| T3 窗口数 | 29 | 19 |
| 第一次调用即截断 | 24 | 2 |
| 第一次截断后出现取消 | 21 | 2 |
| 出现取消的窗口 | 24 | 2 |

取消的结束时刻：C3b 24 次全部落在 59,995–60,170 ms，v2 2 次落在 60,030/60,040 ms；两次数据集里没有一次取消来自 60 秒以外的原因。

### C3b 每次运行的 T3 修改对为什么比 v2 多

按场景拆开看，不是驱动或 Agent 写法的问题：

| 场景 | C3b 对/次 | v2 对/次 |
|---|---:|---:|
| human-agent-capacity-field | 1.00 | 0.67 |
| human-agent-layout-metrics | 0.67 | 1.67 |
| human-agent-pricing-signature | 1.67 | 2.00 |
| human-agent-retry-delay | 1.00 | 1.00 |
| same-owner-budget-field | 1.33 | 1.00 |
| same-owner-retry-helper | 0.67 | 0.67 |
| **6 个共同场景合计** | **19 对 / 18 次** | **21 对 / 18 次** |
| cross-owner-delay-seconds | 2.33 | — |
| cross-owner-quote-rename | 1.67 | — |
| cross-owner-tax-cents | 1.67 | — |
| v2 的 cross-owner-calendar-full / pricing-gross | — | 各 1.0 |

共同场景上 C3b 的修改对更少（19 对 21），差异来自场景构成：C3b 用 3 个真实跨属主场景（平均 1.89 对/次），v2 用的是 2 个已被替换的跨属主场景（平均 1.0 对/次）。驱动修正不改变候选对的形成，只改变 T3 是否真正跑完；v2 每次运行的深判次数接近 1，是因为多数窗口第一次调用就成功，没有重试。

## 三、步骤 2：带记录的小规模重跑

选场景：按 C3b 中 T3 失败次数排序取前 5 个——`cross-owner-delay-seconds`（10 次失败）、`cross-owner-tax-cents`（9）、`cross-owner-quote-rename`（6）、`same-owner-budget-field`（6）、`human-agent-capacity-field`（5）。每场景 1 轮，共 9 次 Agent 运行。

```sh
cd apps/server
ADJUDICATION_BUDGET_SCOPE=v3-c3b-diag node --import tsx scripts/bench-agents.ts \
  --experiment E3 --policy P5 --injection on --repeat 1 --arbitration owner \
  --budget-scope v3-c3b-diag --record-deep ../../.test-workspaces/v3-c3b-diag/records \
  --config ../../docs/conflict-guard/experiment/v2/E3-agent/runtime-config.json \
  --scenarios ../../.test-workspaces/v3-c3b-diag/scenarios.json \
  --out ../../docs/conflict-guard/experiment/v3-journal/C3b-diag/rerun
```

记录在驱动层实现：`apps/server/scripts/deep-recorder.ts`（纯函数 `describeDeepCall`，只整理、不改请求或响应）加 `bench-agents.ts` 的 `--record-deep <dir>` 选项（默认关闭）。它包装传给 `createMiniMaxJudge` 的 `fetch`，在拿到响应后克隆并记录；记录失败只打日志，不影响调用。没有新增产品代码路径或开关。

共记录 16 次深判（轨迹里另有 3 次被取消的调用没有响应可记）：

| 检查点 | 次数 | max_tokens / thinking | finish_reason | completion token | reasoning token | 耗时 |
|---|---:|---|---|---|---:|---:|
| T2 | 4 | 1024 / disabled | stop ×4 | 265–354 | 0 | 2.6–3.9 s |
| T3 | 7 | 4096 / adaptive | stop ×2、length ×5 | stop 2293–3945；length 全部 4096 | length 4095–4096 | stop 17–30 s；length 23.6–46.1 s |
| 折中建议 | 5 | 4096 / adaptive | stop ×4、length ×1 | stop 2002–3630；length 4096 | length 4096 | 24–30 s |

截断调用全部 `finish_reason=length`、`completion_tokens=4096`、`reasoning_tokens≈4096`。T2 与 T3 的输入大小相近（输入字节 3,890–5,589 对 3,889–8,969；prompt token 1,427–1,837 对 1,449–3,249），所以不是输入长度造成的。

## 四、步骤 3：直接重放与对照

用记录的请求体原样重发（`tools/replay-deep.py`，端点 `https://api.minimaxi.com/v1/chat/completions`，参数与产品一致）。

### 原样重放（每个输入 3 次）

| 检查点 | 输入数 | 试验数 | finish_reason | completion 中位数 | 耗时中位数 |
|---|---:|---:|---|---:|---:|
| T2（1024 / disabled） | 4 | 12 | stop 12 | 349 | 3.3 s |
| T3（4096 / adaptive） | 7 | 21 | **length 17、stop 4** | 4,096 | 31.5 s |
| 折中建议（4096 / adaptive） | 4 | 12 | length 7、stop 5 | 4,096 | 28.0 s |

7 个 T3 输入中，5 个在原录制时就截断，重放时这 5 个每次都至少截断一次（其中 4 个三次全截断）；另外 2 个原本成功的输入也各有 1–2 次截断。T3 整体截断率 17/21（81%）。

### 对照（只针对录制时截断的 5 个 T3 输入，每组 3 次）

| 组 | 设置 | 试验数 | finish_reason | completion 中位数 | 耗时中位数（范围） | 成功时的决定 |
|---|---|---:|---|---:|---|---|
| A | `max_tokens=8192`，其余不变 | 15 | stop 7、length 8 | 8,192 | 51.6 s（36.1–84.6） | warn 5、lock 2 |
| B | `thinking=disabled`、`max_tokens=1024` | 15 | **stop 15** | 373 | 3.2 s（1.9–6.6） | allow 15 |

对照 A 说明把上限翻倍并不能解决问题：推理继续把 8192 用满（`reasoning_tokens` 6,776–8,192），仍有 8/15 截断，而且成功调用的耗时中位数 51.6 秒、最长 84.6 秒，超过产品 T3 的 60 秒预算，即使不截断也会被取消。对照 B 说明关闭推理可以稳定完成，但 15 次全部给出 `allow`，与 A 成功时的 `warn`/`lock` 不同——决定内容变了。

## 五、结论（逐条回答）

**1. 截断是不是 `max_tokens` 耗尽造成的；如果不是，是什么。**
是。所有截断调用的 `finish_reason` 都是 `length`，`completion_tokens` 等于 `max_tokens`（4096），其中 `reasoning_tokens` 为 4095–4096，正文没有生成空间。不是输入过长（T2 与 T3 输入 token 相近），也不是正文过长（关闭推理时 completion 仅 261–492）。根因是"自适应推理 + 4096 上限"：推理长度没有约束，模型在 T3 这类需要对照两段代码的输入上会把预算用满。

**2. 取消是不是全部来自 T3 共用的 60 秒预算。**
是。C3b 24 次取消全部在 59.995–60.170 秒结束，v2 的 2 次在 60.03/60.04 秒；没有一次来自其他原因。`finish()` 为整次 T3 只建一个 `AbortSignal.timeout(60_000)`，所有修改对共用，第一次调用截断后重试几乎必然把第二次调用推到 60 秒边界。

**3. 为什么这个问题在 v2 中少见，与 T3 修改对增多、输入变长、端点变化这几个因素的关系。**
- 修改对增多：不是主因。共同场景上 C3b 的修改对更少（19 对 21）；总量增加来自 3 个真实跨属主场景的构成差异。
- 输入变长：不是。T3 输入 prompt token 中位数 1,835 对 1,733，差别约 6%。
- 端点变化：主因。v2 的 T3 成功调用 completion 中位数 1,317，C3b 的成功者 2,594、失败者顶到 4,096；同一批 C3b 输入直接重放仍有 81% 截断，说明当前端点在这些输入上会生成远多于上限的推理。能确定的是"推理长度显著变长"，无法从现有数据区分这是模型版本变化还是服务端负载/采样变化——v2 没有保存请求体，无法用同一输入回放验证。
- 修正后的驱动：不是原因，但放大可见性。v2 的驱动在 T3 之前退出循环，部分撤回没有落到验收快照上；C3b 的驱动让 T3 真正跑完，于是"截断 → 兜底 → 撤回"的后果全部体现在结果里。

**4. 在不改产品的前提下，重跑 P5 能否得到不同的结果。**
不能实质改变。7 个 T3 输入重放 3 次，17/21 截断，5 个原截断输入无一例外；每个 T3 窗口只要一个修改对截断，重试就吃掉剩余预算，下一次调用在 60 秒被取消——C3b 的 29 个窗口里 24 个第一次调用就截断，其中 21 个随后取消。偶发性只体现在"哪一轮、哪个窗口先撞上"，不体现在"会不会撞上"。对照 B 证明存在稳定完成的配置，但它把决定从 `warn`/`lock` 变成 `allow`，属于产品取舍，不在本次诊断范围内改动。

## 六、限制

1. 记录只覆盖有响应的调用：轨迹里 3 次 T3 取消调用没有响应，无法记录；因此"截断"的样本是 7 个 T3 输入 + 5 个折中建议输入，不是全部 27 次 `invalid-format`。离线表把 `invalid-format` 当作截断，依据是记录到的 `invalid-format` 调用 100%（6/6）为 `length`；没有记录到的调用无法逐一确认。
2. v2 没有保存请求体，无法用同一输入回放，因此"端点变化"只能用 completion token 的分布间接支持，不能直接证明。
3. 重跑只覆盖 5 个场景各 1 轮（9 次 Agent 运行），样本小；结论以机制为主，不依赖这 5 轮的成败比例。
4. 对照 A/B 各 15 次，只能说明方向，不能给出稳定的比例。

## 七、预算与费用

`v3-c3b-diag` 登记：agentBaseRuns 20、deep 150、USD 3、fast 20、agentHttpRequests 2000、agentExecutionsIncludingFollowups 20。实际用量：agentBaseRuns 9、deep 97、agentHttpRequests 126、USD 0.36、fast 0。deep 的构成：第 2 步按轨迹计 18 次（含 2 次被取消、无响应）、重放 48 次、对照 30 次，余 1 次为记录之外的调用。未出现 429。

## 八、测试与提交

```sh
pnpm --filter @simplercp/conflict-guard test   # 35 个文件、331 个用例全部通过
pnpm --filter @simplercp/server test           # 56 个文件通过、2 个跳过；337 个用例通过、9 个跳过
```

新增 `apps/server/src/__tests__/deepRecorder.test.ts`（3 个用例）：推理文本只记长度、请求内容脱敏、输入字节与解析结果记录。记录器只在 `--record-deep` 下启用，默认关闭，只读不改判定。

`git status`：干净（见对话摘要）。

## 九、产物与复算

| 文件 | 内容 |
|---|---|
| `offline-stats.json` | C3b 与 v2 每次运行的 T3 修改对、调用、状态、失败模式 |
| `records/` | 第 2 步记录的 16 次深判请求与响应（已脱敏，推理只留长度） |
| `replay.json` | 原样重放与对照 A/B 的逐次结果 |
| `rerun/` | 第 2 步的 5 次 P5 运行结果与守卫轨迹 |
| `tools/offline-stats.py` | 离线统计 |
| `tools/replay-deep.py` | 直接重放与对照 |
| `apps/server/scripts/deep-recorder.ts`、`bench-agents.ts --record-deep` | 驱动层记录器 |

```sh
python3 docs/conflict-guard/experiment/v3-journal/C3b-diag/tools/offline-stats.py
python3 docs/conflict-guard/experiment/v3-journal/C3b-diag/tools/replay-deep.py
```
