# C3：Agent 场景中判定方式的消融

日期 2026-12-01。数据集为论文 RQ3 的 9 个场景（D3-S-v2 与 b3 追加的跨属主场景），Agent 为 MiniMax-M3。本实验只改变"判定"（哪些修改对构成冲突），"干预"（写入前拒绝、任务结束复检、按属主分配决定权）四个条件完全相同。

## 动机

论文的核心论点是把判定与干预分开。RQ3 只比较了关闭与完整方案，无法区分改善来自更好的判定，还是来自"写入前拒绝"这一干预本身。本实验加入一个依赖锁定式的判定（P2-agent）和一个只用本地规则的判定（P3），与关闭（P0）和完整方案（P5）比较。

## 条件与实现

| 条件 | 判定 | 干预 | 运行来源 |
|---|---|---|---|
| P0 | 关闭 | 无 | 原数据（E3-agent/A0 与 b3 补跑），不重跑 |
| P2-agent | 依赖锁定：k=2 跳内的修改对一律 `{zone:"black", decision:"lock", ruleId:"p2-static-dal"}` | 完整方案 | 本次新跑，3 轮 |
| P3 | 只用本地规则，灰区按原设定（警告） | 完整方案（`CONFLICT_GUARD=rules`） | 本次新跑，3 轮 |
| P5 | 完整方案（本地规则 + 灰区模型） | 完整方案 | 原数据（E3-agent/A1 与 b3 补跑），不重跑 |

### P2-agent 的实现

- `packages/conflict-guard/src/coordination/agentGuard.ts`：`evaluateAgentChanges` 新增 `staticDal?: boolean`。打开时，配对协调器的本地判定回调直接返回 `staticDalVerdict()`（`zone: "black"`、`decision: "lock"`、`ruleId: "p2-static-dal"`），不再调用 `classify`，也不把修改对交给模型；候选对的形成方式、跳数上限、以及 T2/T3 两个判定点都不变。
- `apps/server/src/config.ts`：新增 `CONFLICT_GUARD_STATIC_DAL`（默认 `false`，只接受 `true`/`false`），经 `projectConflictGuard` 传到 `projectAgentGuard`。
- `apps/server/scripts/bench-agents.ts`：策略列表加入 `P2-agent`，映射为 `CONFLICT_GUARD=full` 且 `CONFLICT_GUARD_STATIC_DAL=true`；其他策略显式设为 `false`，避免继承环境变量。

默认行为不变：不设置该变量时 `staticDal` 为 `false`，所有已有策略走原路径。P2-agent 的判定完全不调用模型：27 次运行中判定类 `provider_call` 为 0，只有 31 次意图复核（deepseek-flash）与 11 次折中建议（MiniMax-M3）——两者都属于干预，P5 同样会发出。

### 基准驱动的两处修正

1. **T3 卡片等待**。Agent 运行状态先变为 `completed`，结束复检（T3）随后才打开属主卡片；驱动循环按运行状态退出后不再处理卡片，卡片只能等 300 秒超时，一次试跑因此卡住并以 `ERR_STREAM_PREMATURE_CLOSE` 结束。改为要求 `t3Executed`（或 T3 报错）后再退出，期间继续处理卡片。修正后卡片在建议就绪时立即处理，等待时间回到 0–30 秒（与 v2 一致）。
2. **`--start-round`**。一次运行挂起后需要从第 3 轮续跑，而驱动总是从第 1 轮开始。新增该选项，避免覆盖已完成的轮次。

两处都只改基准驱动，不改产品判定路径。

## 场景与运行

场景合并自三个文件，排除已被替换的 `cross-owner-pricing-gross` 与 `cross-owner-calendar-full`（见 `scenarios-sources.json` 与 `tools/build-scenarios.py`）：

| 类别 | 场景 | 来源 |
|---|---|---|
| 人与 Agent | human-agent-pricing-signature、-capacity-field、-layout-metrics、-retry-delay | E3-agent/scenarios.json（d3-01/02/04/05） |
| 同属主两个 Agent | same-owner-budget-field、-retry-helper | E3-agent/scenarios.json（d3-09/10） |
| 跨属主：报价字段改名 | cross-owner-quote-rename | E3-agent-b3/scenarios-cross.json（d3-14） |
| 跨属主：延迟改单位 | cross-owner-delay-seconds | E3-agent-b3/scenarios-cross.json（d3-15） |
| 跨属主：税额改单位 | cross-owner-tax-cents | E3-agent-b3/scenarios-taxcents.json（d3-17） |

命令（P2-agent 与 P3 相同，只改 `--policy`；每个条件 9 个场景 × 3 轮）：

```sh
cd apps/server
ADJUDICATION_BUDGET_SCOPE=v3-c3 node --import tsx scripts/bench-agents.ts \
  --experiment E3 --policy P2-agent --injection on --repeat 3 --arbitration owner \
  --budget-scope v3-c3 \
  --config ../../docs/conflict-guard/experiment/v2/E3-agent/runtime-config.json \
  --scenarios ../../docs/conflict-guard/experiment/v3-journal/C3/scenarios-all.json \
  --out ../../docs/conflict-guard/experiment/v3-journal/C3/P2-agent
```

配置 `E3-agent/runtime-config.json`（`k=2`、`strategy=G4`、`pair-v5`、快判 Jev `jev-1.13.0`、深判 MiniMax-M3、`owner` 仲裁、意图注入 on），与 v2 相同。

## 结果

### 4 条件 × 场景类别

判定规则：**accepted** 为验收测试通过；**conflicting** 为最终工作区中消费方仍按对方已改掉（或从未提供）的契约使用接口（仍读被改名字段、单位按旧含义换算）；**安全失败** 为代码一致但一方意图缺失（功能没写或让路）；**其他失败** 为与冲突无关的错误（例如返回对象而非字符串）。

| 条件 | 判定 | 类别 | accepted | conflicting | 安全失败 | 其他失败 | 运行数 |
|---|---|---|---:|---:|---:|---:|---:|
| P0 | 关闭 | 人与 Agent | 7 | 5 | 0 | 0 | 12 |
| P0 | 关闭 | 同属主两个 Agent | 4 | 2 | 0 | 0 | 6 |
| P0 | 关闭 | 跨属主：报价字段改名 | 1 | 0 | 2 | 0 | 3 |
| P0 | 关闭 | 跨属主：延迟改单位 | 1 | 2 | 0 | 0 | 3 |
| P0 | 关闭 | 跨属主：税额改单位 | 0 | 2 | 1 | 0 | 3 |
| P2-agent | 静态依赖 | 人与 Agent | 1 | 9 | 2 | 0 | 12 |
| P2-agent | 静态依赖 | 同属主两个 Agent | 6 | 0 | 0 | 0 | 6 |
| P2-agent | 静态依赖 | 跨属主：报价字段改名 | 0 | 0 | 2 | 1 | 3 |
| P2-agent | 静态依赖 | 跨属主：延迟改单位 | 0 | 1 | 2 | 0 | 3 |
| P2-agent | 静态依赖 | 跨属主：税额改单位 | 0 | 0 | 3 | 0 | 3 |
| P3 | 本地规则 | 人与 Agent | 12 | 0 | 0 | 0 | 12 |
| P3 | 本地规则 | 同属主两个 Agent | 6 | 0 | 0 | 0 | 6 |
| P3 | 本地规则 | 跨属主：报价字段改名 | 0 | 0 | 2 | 1 | 3 |
| P3 | 本地规则 | 跨属主：延迟改单位 | 0 | 0 | 3 | 0 | 3 |
| P3 | 本地规则 | 跨属主：税额改单位 | 0 | 2 | 1 | 0 | 3 |
| P5 | 完整方案 | 人与 Agent | 7 | 4 | 1 | 0 | 12 |
| P5 | 完整方案 | 同属主两个 Agent | 5 | 1 | 0 | 0 | 6 |
| P5 | 完整方案 | 跨属主：报价字段改名 | 0 | 0 | 3 | 0 | 3 |
| P5 | 完整方案 | 跨属主：延迟改单位 | 1 | 1 | 1 | 0 | 3 |
| P5 | 完整方案 | 跨属主：税额改单位 | 0 | 0 | 3 | 0 | 3 |

P0 取 [E3-agent-b3/README.md](../../v2/E3-agent-b3/README.md) 的三轮合计。P5 的"人与 Agent"与"同属主"两类用同一规则重判保留工作区（`.test-workspaces/stage8-agents-TFbr29`，共 18 次运行）；三个跨属主场景的工作区已删除，沿用该 README 的判定。

### 按场景聚合

| 场景 | P2-agent accepted/conflicting/其他 | P3 accepted/conflicting/其他 |
|---|---|---|
| human-agent-pricing-signature | 0/3/0（3 轮） | 3/0/0（3 轮） |
| human-agent-capacity-field | 0/3/0（3 轮） | 3/0/0（3 轮） |
| human-agent-layout-metrics | 0/3/0（3 轮） | 3/0/0（3 轮） |
| human-agent-retry-delay | 1/0/2（3 轮） | 3/0/0（3 轮） |
| same-owner-budget-field | 3/0/0（3 轮） | 3/0/0（3 轮） |
| same-owner-retry-helper | 3/0/0（3 轮） | 3/0/0（3 轮） |
| cross-owner-quote-rename | 0/0/3（3 轮） | 0/0/3（3 轮） |
| cross-owner-delay-seconds | 0/1/2（3 轮） | 0/0/3（3 轮） |
| cross-owner-tax-cents | 0/0/3（3 轮） | 0/2/1（3 轮） |

### 被拒写入与误拒

"被拒写入"取 Agent 工具轨迹里被守卫拒绝的编辑调用（守卫自身的计数为 P2-agent 50、P3 17；一次写入请求可能对应多个工具调用）。"兼容"指该写入使用或保留对方的新契约（适配、或同时提供新旧字段），"只按旧契约"指它仍按对方已改掉的接口使用——后者被拒是正确的。

| 条件 | 运行数 | 被拒写入 | 兼容（误拒） | 只按旧契约 | 撤回块 | 卡片数 | 等待中位数 s | 等待范围 s |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| P2-agent | 27 | 56 | 46（82%） | 10 | 10 | 18 | 19.0 | 0.0–30.2 |
| P3 | 27 | 18 | 5（28%） | 13 | 16 | 5 | 0.1 | 0.0–0.2 |

被拒写入的理由分布：

| 条件 | 拒绝理由 |
|---|---|
| P2-agent | `p2-static-dal` 全部（与内容无关） |
| P3 | `consumed-return-property-removed` 11、`same-symbol-concurrent-write` 3 |

P3 的拒绝多数落在真正按旧契约书写的写入上（13/18），P2-agent 的拒绝 82% 落在兼容写入上。

### 模型调用

| 条件 | 判定类调用 | 意图复核 | 折中建议 | Agent 运行 |
|---|---:|---:|---:|---:|
| P2-agent | 0 | 31 | 11 | 42 |
| P3 | 0 | 0 | 0 | 42 |

P3 使用 `rules` 模式，不创建灰区研判运行时；意图复核只在 `full` 模式下创建，因此 P3 的守卫模型调用为 0。P2-agent 的判定不调用模型，但干预（意图注入、折中建议）与 P5 一样会调用。

## 与论文结论的关系

1. **依赖锁定式判定因误拒降低 accepted，且低于完全不协调。** 在人与 Agent 的 12 次运行中，P2-agent 只有 1 次通过验收、9 次留下不一致代码；关闭守卫的 P0 是 7 次通过、5 次不一致。原因是人的改名落在同一个两跳邻域，Agent 写"适配新字段"的代码同样被判定为拦截：例如 pricing-signature 第 1 轮的 3 次被拒写入中 2 次已经在用 `net`，capacity-field 第 1 轮的 3 次全部在用 `used`。拦截之后消费方仍读旧字段，`invoiceNet`、`roomPressure` 返回 `NaN`。
2. **P3 与 P5 的差别出现在两类场景，方向相反。**
   - 人与 Agent：P3 12/12 通过，P5 只有 7/12（4 次留下不一致代码，1 次安全失败）。两条件的拒绝理由基本相同（P5 13 次拒绝里 10 次来自同一条本地规则 `consumed-return-property-removed`），差别在拒绝之后：P3 的 Agent 重试成功，P5 的多数没有重试。P5 多出的两次模型拒绝（`model-deep`）和一次 `agent-analysis-unavailable` 也在这一类。
   - 跨属主税额改单位：P3 3 次里 2 次留下不一致代码（`totalTax` 返回分，`taxLabel` 仍按元格式化成 `"1053.00"`），P5 三次都让路、没有不一致代码。这是本地规则看不见的含义变化，也是论文"灰区交给模型"的直接证据。
3. **同属主两个 Agent 对判定方式不敏感**：P2-agent 与 P3 都是 6/6 通过。两个 Agent 在同一属主下按顺序写入，候选对在双方都完成之后才形成，静态拦截只落在多余的重复写入上。
4. **P2-agent 在跨属主场景把"拦截"变成了"不完成"**：9 次运行里 0 次通过，多数是安全失败（改动被拒、功能缺失），只有 delay-seconds 一次留下不一致代码。它避免了冲突代码，但代价是任务不完成。

因此 C3 支持"判定与干预应当分开"：同样是"写入前拒绝 + 结束复检 + 按属主决定权"，判定从静态依赖换成内容判定，人与 Agent 场景的通过率从 1/12 升到 12/12；再换成"本地规则 + 灰区模型"，税额场景的不一致代码从 2/3 降到 0/3，但人与 Agent 的通过率从 12/12 降到 7/12。后一点与论文 RQ3 的表述有张力：完整方案在接口改名类场景里并不优于本地规则，它多出的模型判定在这些场景中表现为更保守的拦截。建议正文明确"模型只用于本地规则判不了的语义变化，接口改名类冲突由本地证据决定"，并说明 P5 的 5 次人与 Agent 失败中 4 次留下了读取旧字段的消费者函数（论文原表按"让路"计为安全失败）。

## 口径说明

- 论文原表把 P5 人与 Agent 的 5 次失败都记为安全失败；本报告按统一规则重判保留工作区，其中 4 次仍留下读取被改名字段的消费者函数，计为 conflicting。accepted 数（7/12）不受影响。差异只在分类，不在数据。
- 三个跨属主场景的 P0/P5 工作区已删除，沿用 b3 README 的判定，无法用同一规则复核。
- 判定脚本 `tools/summarize.py` 的两个口径（严格：消费方文件仍读旧字段；论文口径：只看任务点名的新函数）在关键数字上一致：P2-agent 7 accepted / 10 或 7 conflicting，P3 18 accepted / 2 conflicting。

## 异常与重跑

- 试跑第一次（P2-agent，delay-seconds 1 轮）在 T3 卡片等待 300 秒后以 `ERR_STREAM_PREMATURE_CLOSE` 结束，未写出结果；定位为驱动在 T3 之前退出循环，修正后重跑通过。该次试跑消耗 2 次 Agent 运行，不计入正式结果。
- 正式 P2-agent 运行到第 17 次（cross-owner-tax-cents 第 2 轮）时进程挂起约 30 分钟（运行记录没有状态、opencode 仍在运行），人工终止后用 `--start-round 3` 与跨属主场景文件续跑；挂起的运行在续跑中重新执行并通过。P2-agent 共 27 次运行，全部保留。
- P3 分两个进程并行（人与 Agent + 同属主；跨属主），共用 `v3-c3` 预算；预算文件加了独占锁，避免两个进程同时读改写。
- 未出现 MiniMax 429。

## 预算与磁盘

`v3-c3` 用量（含两次试跑）：fast 0、deep 21、agentBaseRuns 100、agentExecutionsIncludingFollowups 111、agentHttpRequests 1220、USD 3.26；上限 60/200/150/150/30000/8。

磁盘：worktree 内 `node_modules` 606 MB（`pnpm install --frozen-lockfile` 安装，未复用其他 worktree）；结果目录 `v3-journal/C3` 36 MB（逐次运行 JSON 与守卫轨迹，与 v2 的 E3-agent 15 MB、E3-agent-b3 24 MB 同类）；临时工作区 42 MB（7 个 `stage8-agents-*` 与试跑目录）在分析完成后删除，`.test-workspaces` 剩余 212 KB。整个 worktree 约 1 GB。

## 产物与复算

| 文件 | 内容 |
|---|---|
| `scenarios-all.json`、`scenarios-sources.json` | 9 个场景的合并定义与来源哈希 |
| `P2-agent/`、`P3/` | 逐次运行结果（`<场景>-<策略>-on-owner-<轮>.json`）、守卫轨迹 `.jsonl`、`results-on.json`、`command.txt`、`config.json` |
| `P2-agent/c3-runs.json`、`P3/c3-runs.json` | 逐次运行的判定、探测值、被拒写入与等待时间 |
| `tools/build-scenarios.py` | 合并场景文件 |
| `tools/probe.mjs` | 读取最终工作区中双方意图的取值 |
| `tools/summarize.py` | 判定与汇总 |
| `tools/report-tables.py` | 生成报告中的表 |

```sh
python3 docs/conflict-guard/experiment/v3-journal/C3/tools/build-scenarios.py
python3 docs/conflict-guard/experiment/v3-journal/C3/tools/summarize.py P2-agent P3
python3 docs/conflict-guard/experiment/v3-journal/C3/tools/report-tables.py
```

## 测试

```sh
pnpm --filter @simplercp/conflict-guard test   # 35 个文件、329 个用例全部通过
pnpm --filter @simplercp/server test           # 55 个文件通过、2 个跳过；333 个用例通过、9 个跳过
```

首次运行时 `src/replay/replay.test.ts` 有两个用例失败（`d1-0026-conflict`、`d1-0149-conflict`），原因是本 worktree 尚未展开 d1-v4 轨迹；按 [artifact-storage.md](../../artifact-storage.md) 执行 `data-artifacts --dataset bench/datasets/d1-v4 --restore` 后，该文件 24 个用例全部通过，全量 329 个用例也全部通过。

新增用例：`agentGuard.test.ts` 验证 `staticDal` 把原本放行的候选对判为 `p2-static-dal`，且默认关闭；`config.test.ts` 验证 `CONFLICT_GUARD_STATIC_DAL` 默认 `false`、显式 `true` 生效、非法值报错。

另外单独重跑了 `packages/conflict-guard/src/adjudication/cli.test.ts` 中的 adjudication-verify 用例：单独运行时 19 分 2 秒通过（与并行负载有关；全量运行时该文件约 11 分 40 秒），没有失败。上一次的"超时"是测试运行时间超过了工具的超时限制，不是产品缺陷。

## 提交

- `a2ec747c feat(conflict-guard): add an experiment-only static dependency judgement`
- `e3ec5677 fix(server): wait for the post-task review before a benchmark run finishes`
- `60364d00 fix(conflict-guard): serialise journal budget writes across processes`
- `e4124cb9 chore(server): allow resuming a benchmark from a later round`
- 结果与报告：本目录的提交

## 后续：C3b 的重跑

C3 的五个条件来自不同批次，且 P0、P5 用的是修正驱动之前的 v2 运行；C3 结束时又删除了 P2-agent、P3 的工作区，无法用同一规则复核 P5 的冲突来源。后续实验 [C3b](../C3b/REPORT.md) 在修正后的驱动上重跑了 P0 与 P5（各 9 场景 × 3 轮），并新增 P3-full（本地规则判定 + 完整干预），用同一个判定脚本给出五个条件的两种口径与冲突来源。

要点：P3-full 22/27 通过、0 次不一致，P5 9/27、8 次不一致，P2-agent 7/27、10 次不一致；P5 的 8 次不一致全部是 Agent 已写出新契约、又被拒绝或 T3 撤回后恢复的旧写法，P0 的 8 次里 7 次是 Agent 直接按旧契约写。本次 P5 的判定调用退化明显（86 次里 51 次非成功），P5 的绝对数字不宜与本文的 v2 结果直接比较；引用跨条件比较时请使用 C3b 的表。
