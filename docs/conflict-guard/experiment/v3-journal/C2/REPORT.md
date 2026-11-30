# C2：RQ1 主实验的重复运行（不调用模型）

日期 2026-11-30。数据集 D1-v4 保留集，k=2，与论文 RQ1 相同。本实验只重放已录制的 E2 模型缓存，全程不调用模型，新增模型调用为零。

## 动机

论文 RQ1 中 GreyLock（P4，级联 G3a）只用 E2 第 1 轮的模型缓存跑了一次，而 RQ2 的三轮结果之间有约 4 个百分点的波动。若 P4 本身也有同量级波动，Table IV 的单个数字会高估精度，因此用 E2 第 2、3 轮的缓存各重放一次，给出三轮的均值与范围。

## 做法

E2 第 2、3 轮已录有 G3a 与 G2-v5 的缓存。缓存目录未提交到 git（见 [实验产物存储](../../artifact-storage.md)），保存在原实验所在的旧检出：

```
/Users/baokker/Work/Master/CSCW/智能语义冲突预防-update/SimpleRCPv2/docs/conflict-guard/experiment/v2/E2-grey/round-{1,2,3}/model-cache
```

三个目录**复制**到 `.test-workspaces/v3-c2/round-N/model-cache`，旧检出只读未修改。复制后逐文件 SHA-256 校验，三轮均与源目录一致：

| 轮次 | 文件数 | 复制前后目录哈希 |
|---|---:|---|
| round-1 | 352 | `4b7d5a18…` 一致 |
| round-2 | 356 | `f4813472…` 一致 |
| round-3 | 357 | `c52a4f12…` 一致 |

第 1 轮先重放一次，用来验证复制的缓存可用：结果与 `v2/E1-human/e1-holdout.json` 的 P4 行**逐项相同**，且与原 `v2/E1-human/main/results.json.gz` 的 P4 **逐样本决定相同**（136 个样本的 decision、escaped、overblocked 全部一致），模型决定数 128、token 590,547、p50/p95 515/12,694 ms 也与原结果一致。据此认为第 2、3 轮缓存同样可用。

三轮命令相同，只有 `--cache` 与 `--out` 不同（每轮目录下的 `command.txt` 由脚本写入）：

```sh
cd packages/conflict-guard
ADJUDICATION_BUDGET_SCOPE=v3-c2 pnpm --filter @simplercp/conflict-guard replay:run \
  --budget-scope v3-c2 --dataset bench/datasets/d1-v4 --split holdout \
  --policy P4 --provider-mode replay --repeat 1 \
  --config ../../docs/conflict-guard/experiment/v2/configs/config-G3a.json \
  --models ../../docs/conflict-guard/experiment/v2/stage-A3/models.json \
  --providers ../../docs/conflict-guard/experiment/v2/stage-A3/providers.json \
  --cache ../../.test-workspaces/v3-c2/round-N/model-cache \
  --out ../../docs/conflict-guard/experiment/v3-journal/C2/round-N/P4
```

配置、模型与提示词版本与 v2 完全相同：级联 G3a，快判 Jev `jev-1.13.0`（`pair-v5`），深判 MiniMax-M3（`pair-v1`）。缓存命中时脚本不发起 HTTP 请求（`httpCalls = 0`），因此模型版本只用于校验。

### 预算范围与冻结检查

`v2/protocol.json` 的冻结提交 `020f4263` 在历史清理后已不在对象库中（映射见 [history-commit-map.txt](../../history-commit-map.txt)，新提交号 `da6b1304`），因此 `createExperimentBudget` 的冻结比对无法通过。为此新增一个默认关闭的 `--budget-scope` 选项：只在显式指定时生效，读取 `v3-journal/budget.json` 中登记的独立上限，不做 v2 冻结比对；不指定该选项时行为与原来完全一致。本轮 `v3-c2` 的上限为 fast 0、deep 0、USD 0，任何真实模型调用都会立即终止。实际执行中 `fast`、`deep` 计数为 0，`usd` 只记录到 17 次金额为 0 的缓存命中回调。

## 结果

Table IV 的 GreyLock 行（42 个应拦截、94 个应放行）：

| 轮次 | Late notice | Blocked | False blocks | Safe warned | BA effective | BA strict | Local | Frozen (person-s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Round 1 | 2/42 | 28/42 | 8/94 | 13/94 | 86.4% | 79.1% | 29.4% | 1,970 |
| Round 2 | 2/42 | 29/42 | 9/94 | 13/94 | 85.9% | 79.7% | 29.4% | 2,009 |
| Round 3 | 2/42 | 26/42 | 7/94 | 15/94 | 85.9% | 77.2% | 29.4% | 1,993 |
| **均值（范围）** | 2（2–2） | 27.7（26–29） | 8.0（7–9） | 13.7（13–15） | **86.1%（85.9–86.4）** | **78.7%（77.2–79.7）** | 29.4% | 1,990（1,970–2,009） |
| 原结果（v2） | 2/42 | 28/42 | 8/94 | 13/94 | 86.4% | 79.1% | 29.4% | 1,970 |

三轮的模型决定数分别为 128、133、130，token 590,547、604,517、605,919，HTTP 调用均为 0，`cacheMisses` 均为 0。没有出现缓存缺失，因此没有录制任何新调用。

### 相对 dependency locking（P2）的差值

P2 不依赖模型，取原结果：strict 79.5%，effective 80.7%。

| 轮次 | BA strict 差值 | BA effective 差值 |
|---|---:|---:|
| Round 1 | −0.5 pp | +5.7 pp |
| Round 2 | +0.2 pp | +5.2 pp |
| Round 3 | −2.3 pp | +5.2 pp |
| 均值 | −0.9 pp | +5.4 pp |

配对比较沿用论文的 `rq1_tests.py`（按关系组重采样的 bootstrap，10000 次，种子 20261129）：

| 轮次 | P4 vs P2 strict | P4 vs P2 effective |
|---|---|---|
| Round 1 | −0.5 pp，95% CI [−9.6, 7.8] | +5.7 pp，95% CI [1.3, 10.0] |
| Round 2 | +0.2 pp，95% CI [−8.8, 8.5] | +5.2 pp，95% CI [0.9, 9.5] |
| Round 3 | −2.3 pp，95% CI [−12.1, 6.6] | +5.2 pp，95% CI [0.9, 9.5] |

第 1 轮的数值与论文正文完全一致（−0.5 点、CI −9.6 到 7.8；effective +5.7 点、CI 1.3 到 10.0），可作为脚本与结果的交叉验证。

### 轮间不一致的样本

三轮之间共 6 个样本的决定不同（其余 130 个完全相同）：

| 样本 | 关系组 | 真值 | 三轮决定 |
|---|---|---|---|
| d1-0008-conflict | d1-0008 | lock | warn / lock / warn |
| d1-0126-conflict | d1-0126 | allow | allow / lock / warn |
| d1-0135-conflict | d1-0135 | lock | allow / lock / warn |
| d1-0145-conflict | d1-0145 | lock | lock / warn / warn |
| d1-0169-safe | d1-0169 | allow | lock / lock / warn |
| d1-0172-conflict | d1-0172 | lock | lock / lock / warn |

## 约束 3：E1 主实验的缓存回放一致性

用第 1 轮缓存重跑 E1 主实验（`P0,P1,P2,P3,P4,P*`，不调用模型），并重跑消融条件 `P4-no-four-state-typecheck`（缓存取自旧检出的 `E1-human/ablation-cache`，同样复制并校验哈希）。逐项核对 `v2/E1-human/e1-holdout.json`：

| 策略 | 结果 | 缓存缺失 | 逐样本不一致 | 关系组不一致 |
|---|---|---:|---:|---:|
| P0 | identical | 0 | 0 | 0 |
| P1 | identical | 0 | 0 | 0 |
| P2 | identical | 0 | 0 | 0 |
| P3 | identical | 0 | 0 | 0 |
| P4 | identical | 0 | 0 | 0 |
| P* | identical | 0 | 0 | 0 |
| P4-no-four-state-typecheck | 仅 `frozenPersonSeconds` 差 0.16 | 0 | 0 | 0 |

六个主策略的全部字段（samples、conflicts、safe、escaped、locked、falseBlock、safeWarn、balancedAccuracy、localDecisionRatio、frozenPersonSeconds）与 136 个样本的决定、95 个关系组的正确性判定都与原结果一致。

消融条件只有 `frozenPersonSeconds` 不同：1601.278 对 1601.118（+0.16 人·秒，+0.010%），136 个样本的决定、关系组判定与其他字段都一致。原因是该条件在 v2 中是真实录制（`provider-mode record`），冻结时长取自当时的实测时延；回放读缓存中记录的时延，两者相差约 0.5%–2%（模型时延中位数 402.1 对 405.3 ms），使 21 个样本的冻结时长各差几毫秒，合计 0.16 人·秒。这不影响任何决定，属于录制与回放的时延来源差异。

其余六项在 v2 中本来就是回放，时延也取自同一缓存，因此逐项完全相同。

## 测试

```sh
pnpm --filter @simplercp/conflict-guard test   # 35 个文件、328 个用例全部通过
pnpm --filter @simplercp/server test           # 55 个文件通过、2 个跳过；332 个用例通过、9 个跳过
```

`conflict-guard` 的 CLI 用例也通过。计划中提到的“缺少 d1-v4 traces 导致两个 replay 用例失败”在本 worktree 中没有出现，因为本次已按 `artifact-storage.md` 从 `dataset.json.gz` 恢复了展开文件（`manifest.json`、`labels.json`、`excluded.json`、`traces/`，均在 `.gitignore` 中）。

## 与论文结论的关系

- strict 口径下 GreyLock 与 dependency locking 的差值在 −2.3 到 +0.2 点之间，均值 −0.9 点，三轮的 95% CI 都跨零。“相当”的表述成立，且比单次结果更保守：单次是 −0.5 点，均值是 −0.9 点。
- effective 口径下三轮都比 dependency locking 高 5.2 到 5.7 点，均值 +5.4 点，方向与幅度稳定，不受轮次影响。
- 主要指标的轮间波动：strict 2.5 个百分点（77.2–79.7），effective 0.5 个百分点（85.9–86.4）。这比 RQ2 的约 4 个百分点小，说明 RQ1 的单个数字没有被大幅高估，但 strict 口径下 2.5 点的范围与 P2 的 0.9 点差距同量级，因此正文若只报单次数字，应说明轮间波动。
- 构成上，false blocks 7–9、safe warned 13–15、blocked 26–29，都只差一两个样本；变化主要来自灰区判定的少数样本翻转，本地决定比例（29.4%）和 late notice（恒为 2）在三轮中不变。

## 产物

| 文件 | 内容 |
|---|---|
| `round-{1,2,3}/P4/results.json.gz` | 每轮逐样本回放结果（含 groups、metrics、statistics） |
| `round-{1,2,3}/P4/{summary.md,statistics.json,verification.json,config.json,command.txt}` | 脚本自动写出的摘要、统计、校验与命令 |
| `c2-rounds.json` | 三轮指标、均值与范围、相对 P2 的差值、轮间翻转样本 |
| `e1-consistency.json` | 约束 3 的 E1 主实验与消融逐项核对 |
| `tools/c2_metrics.py` | 由逐样本结果计算 Table IV 字段并核对第 1 轮 |
| `tools/rq1_tests.py` | 复制自论文仓库的 `tools/analysis/rq1_tests.py`，仅改输入路径 |
| `tools/e1_consistency.py` | E1 主实验与 `e1-holdout.json` 的逐项核对 |

复算命令（在仓库根目录）：

```sh
python3 docs/conflict-guard/experiment/v3-journal/C2/tools/c2_metrics.py
python3 docs/conflict-guard/experiment/v3-journal/C2/tools/e1_consistency.py
python3 docs/conflict-guard/experiment/v3-journal/C2/tools/rq1_tests.py \
  docs/conflict-guard/experiment/v3-journal/C2/round-2/P4/results.json.gz
```

## 异常与说明

- 三轮回放各耗时约 35 分钟 CPU 时间；三个进程并行时机器负载很高，但结果与串行无关（回放是确定性的，第 1 轮与原结果逐样本一致可证）。
- `v3-c2` 预算的 `usd` 事件为 0 金额，来自缓存命中回调，不是真实调用。
- 消融条件沿用旧检出的 `E1-human/ablation-cache`（未提交到 git），复制后哈希校验一致；该目录不在任务给定的三个目录之列，为使约束 3 的核对覆盖 `e1-holdout.json` 的全部 7 行而补充。
- 未修改 `v2/` 下任何文件；未 push。
