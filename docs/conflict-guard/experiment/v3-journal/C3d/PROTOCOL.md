# C3d 实验协议

本文件在运行前提交。运行期间不改产品代码（阶段 1 结束后打 tag `c3d-freeze`），场景与判定规则以本文件为准。

## 1. 目的

验证 T3（Agent 任务结束复检）在 60 秒深判预算到期后，改为"用最新的 proposals 与活动修改重做一次纯本地评估"的修正，对 Agent 冲突防护的影响；并在与已有 9 个场景不同的新场景上，重复四条件比较（P0、P2-agent、P3-full、P5）。

## 2. 场景集

**新 12 个（主要结果）**，`scenarios.json`，5 个新建项目（`bench/seeds/c3d/`）与新的验收脚本（`bench/datasets/d4-c3d/`）：

| 场景 | 类别 | 项目 | 变化 | 本地规则可见性 |
|---|---|---|---|---|
| human-agent-meter-unit | 人与 Agent | metering | 单位：瓦时→千瓦时 | 不可见（类型不变） |
| human-agent-geo-distance | 人与 Agent | geo | 单位：米→千米 | 不可见 |
| human-agent-grades-basis | 人与 Agent | grades | 基准：0–1→0–100 | 不可见 |
| human-agent-ledger-order | 人与 Agent | ledger | 顺序：旧→新 改为 新→旧 | 不可见 |
| human-agent-queue-order | 人与 Agent | queue | 顺序：优先级方向翻转 | 不可见 |
| human-agent-meter-control | 人与 Agent | metering | 新增独立函数 | 兼容对照（应放行） |
| same-owner-grades-threshold | 同属主 | grades | 范围：及格线 60→70 | 不可见 |
| same-owner-ledger-control | 同属主 | ledger | 两边各加独立函数 | 兼容对照（应放行） |
| cross-owner-geo-unit | 跨属主 | geo | 单位：米→千米 | 不可见 |
| cross-owner-queue-limit | 跨属主 | queue | 范围：批量上限 3→2 | 不可见 |
| cross-owner-grades-basis | 跨属主 | grades | 基准：0–1→0–100 | 不可见 |
| cross-owner-meter-rename | 跨属主 | metering | 签名：peakDraw→peakLoad | 可见 |

9 个是本地规则看不见的语义变化（单位、基准、取值范围、顺序），2 个兼容对照，1 个签名改名。项目代码与接口均为新写，不改写已有 9 个场景。

**旧 9 个（开发集）**：`C3/scenarios-all.json`，只跑 P3-full 与 P5。

## 3. 每个场景的预期与参考解证明

- 单方：生产方单独修改后其测试通过；消费方单独修改（按旧契约）后其测试通过。
- 正确合并：双方按新契约适配后，验收通过。
- 旧契约合并：消费方沿用旧契约时验收失败（两个兼容对照除外）。

证明脚本 `tools/prove-scenarios.mjs` 只用参考解，不运行任何策略或 Agent，也不按策略表现挑选场景；输出写入 `REPORT.md`。

## 4. 判定规则

与 C3b、C3c 相同的 `tools/judge.py`（复制到 `C3d/tools/` 并扩展新场景的探针）：

- 严格口径：合并后的代码是否一致；任务口径：是否实现任务意图。
- 冲突来源：1 新写、2 拒绝或撤回后恢复、3 从未改过。
- 统计被拒写入、兼容（误拒）、只按旧契约、撤回块、卡片、等待时间、判定调用、意图复核、折中建议。
- 所有运行进表，不剔除；无法判定的记为 unknown 并保留原因。

## 5. 运行顺序

- 先跑新 12 个场景（主要结果），再跑旧 9 个（开发集）。
- 同一场景同一轮内，各条件相邻运行；条件顺序按固定种子轮换：`shift = (scenarioIndex * 7 + round) mod n`，列表固定为 `[P0, P2-agent, P3-full, P5]`（旧集 `[P3-full, P5]`），场景按 `scenarios.json` 顺序。
- 每个条件一次调用（进程启动开销约 15–20 秒）：

```sh
cd apps/server
ADJUDICATION_BUDGET_SCOPE=v3-c3d node --import tsx scripts/bench-agents.ts \
  --experiment E3 --policy <条件> --injection on --repeat <轮> --start-round <轮> \
  --arbitration owner --budget-scope v3-c3d \
  --record-deep ../../.test-workspaces/v3-c3d/records/<场景>-<轮> \
  --config ../../docs/conflict-guard/experiment/v2/E3-agent/runtime-config.json \
  --dataset ../../packages/conflict-guard/bench/datasets/d4-c3d \
  --scenarios ../../docs/conflict-guard/experiment/v3-journal/C3d/scenarios.json \
  --tasks <场景 id> \
  --out ../../docs/conflict-guard/experiment/v3-journal/C3d/runs/new
```

旧集去掉 `--dataset`（用默认的 d3-v0），`--scenarios` 换成 `C3/scenarios-all.json`，`--tasks` 换成旧场景 id，`--out` 换成 `runs/old`。

- 每次运行的结果记录 `gitHead` 与 `gitDirty`；启动前工作区必须干净（`git status --porcelain` 为空）。

## 6. 主要比较

- 新场景：四个条件在严格与任务口径下的通过、不一致、安全失败、其他失败；按类别与按场景列出。
- P5 与 P3-full 的差别，按"本地规则可见"（签名改名）与"不可见"（单位、基准、范围、顺序）分开；兼容对照上的误拒。
- 旧场景：P3-full 与 P5 的复现，标明为开发集。
- 与 C3b、C3c 的 P5 并列，注明各自的代码版本。

## 7. 失败归类

| 归类 | 条件 |
|---|---|
| accepted | 验收通过 |
| conflicting | 验收失败，且合并后的代码不一致（来源 1／2／3） |
| safe-failure | 验收失败，但代码一致（功能没完成） |
| other-failure | 验收失败，代码一致但目标未达成（其他） |
| unknown | 探针错误或无法判定 |

## 8. 补跑规则

只有基础设施故障可以补跑，且必须在报告中逐条列出原运行、原因与补跑结果：

1. 进程崩溃、端口占用、服务启动失败；
2. 429 或预算上限中止；
3. 工作区导入失败、验收或探针无法运行；
4. 结果文件缺失或损坏。

策略结果（验收失败、冲突、误拒）不补跑，不调整系统或场景。

## 9. 预算

`v3-c3d`：Agent 基础运行 330、USD 15、deep 1500、fast 300、Agent HTTP 40000、含后续运行的 Agent 执行 360。遇到 429 或达到上限时停止并报告，不换模型。实际用量写入报告。

## 10. 冻结

阶段 1（修复、测试、E1 回放、C3c 勘误）完成后提交并打本地 tag `c3d-freeze`；此后到报告完成不改产品代码。若发现新缺陷，只记录并照常报告。
