# S1-safe：真实安全合并上的误拦回放

- 状态：**完成**
- 分支：`paper/greylock`
- 冻结协议：`PROTOCOL.md`，提交 `d50627ef`
- 数据集：`packages/conflict-guard/bench/datasets/s1-safe-v1`
- 预算 scope：`s1-safe`（fast 300 / deep 100），登记于 `docs/conflict-guard/experiment/v3-journal/budget.json`

## 1. 冻结规则与执行漏斗

规则见 `PROTOCOL.md`（提交 `d50627ef`）。本报告只使用该协议产生的样本；第一阶段 `PILOT.md` 的 allow 标签在满足协议第 2–5 节时复用，清单中记为 `labelSource: "pilot"` 或 `"frozen-s1"`。

| 步骤 | 数量 |
|---|---:|
| 候选仓库（`scripts/s1-real/repos.json`） | 35 |
| 初筛遍历合并提交 | 3,146 |
| 通过范围筛选（pilot 口径） | 49 |
| 四版本 3 次运行均通过 | 23 |
| 形成修改对（P3, k=2） | 7 |
| 最终数据集样本 | 23 |

说明：40–60 个形成修改对的目标**没有达到**。冻结协议要求双方只改 `.ts`、每侧 ≤10 符号、总改动 ≤300 行、文本无冲突，并且数据集基线只包含被修改文件；真实合并中约 70% 的 allow 样本两侧改动相距很远，P3 不形成 pair。最终只有 7 个 pair-forming 样本，来自 5 个仓库（zod、immer、react-hook-form、routing-controllers，按 pair 样本计）。这是本实验最重要的可行性限制。

## 2. 数据集构成

| 仓库 | 许可证 | 样本数 | 形成修改对 |
|---|---|---:|---:|
| casbin/node-casbin | Apache-2.0 | 1 | 0 |
| colinhacks/zod | MIT | 4 | 2 |
| gvergnaud/ts-pattern | MIT | 2 | 0 |
| immerjs/immer | MIT | 4 | 1 |
| jquense/yup | MIT | 1 | 0 |
| node-cron/node-cron | ISC | 1 | 0 |
| pmndrs/zustand | MIT | 2 | 0 |
| react-hook-form/react-hook-form | MIT | 4 | 3 |
| supermacro/neverthrow | MIT | 2 | 0 |
| typestack/routing-controllers | MIT | 2 | 1 |
| **合计** | | **23** | **7** |

单仓库最大 4/23 = 17.4%，满足 ≤20% 的约束；仓库数 10，满足 ≥10 的约束。

每个样本的来源仓库、许可证、`B/P1/P2/A` 提交号、修改文件、符号数、行数、四版本测试证据与 P3 pair 数记录在 `manifest.json` 的 `source` 字段。数据集的 `labels.json` 全部为 `allow`；`excluded.json` 为空。

## 3. 回放结果

回放命令（在 `packages/conflict-guard` 下）：

```sh
node --experimental-strip-types scripts/adjudication-run.ts \
  --dataset bench/datasets/s1-safe-v1 --split holdout \
  --policy P0,P1,P2,P3,P4,P* --provider-mode replay --repeat 1 \
  --config ../../docs/conflict-guard/experiment/v2/configs/config-G3a.json \
  --models ../../docs/conflict-guard/experiment/v2/stage-A3/models.json \
  --providers ../../docs/conflict-guard/experiment/v2/stage-A3/providers.json \
  --cache ../../docs/conflict-guard/experiment/s1-real/model-cache \
  --budget-scope s1-safe --out ../../docs/conflict-guard/experiment/s1-real/replay-merged
```

P4/P* 使用补录完整缓存后的单独回放，再与 P0–P3 的首次回放合并；P4 `cacheMisses = 0`。

### 3.1 全部 23 个样本

主指标按提示词取“被至少一次拦截或冻结”的样本比例；同时给出与 RQ1 可比的“最终决定为 lock”的误拦数。

| 策略 | 样本 | 至少一次拦截/冻结 | 误拦率（95% Wilson） | 最终 lock | 安全修改被警告 | 冻结人·秒（总和） | 冻结次数/小时 | 警告事件/小时 | 本地决定比例 |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|
| P0 | 23 | 0 | 0.0% [0.0, 14.3] | 0 | 0 | 0.0 | 0.00 | 0.00 | N/A |
| P1 | 23 | 23 | 100.0% [85.7, 100.0] | 10 | 0 | 7,061.9 | 58.17 | 0.00 | N/A |
| P2 | 23 | 23 | 100.0% [85.7, 100.0] | 9 | 0 | 5,962.3 | 98.57 | 0.00 | N/A |
| P3 | 23 | 5 | 21.7% [9.7, 41.9] | 5 | 7 | 632.0 | 28.28 | 108.27 | 51.0% |
| P4 (G3a) | 23 | 5 | 21.7% [9.7, 41.9] | 5 | 6 | 632.0 | 48.48 | 51.71 | 65.3% |
| P* | 23 | 0 | 0.0% [0.0, 14.3] | 0 | 0 | 0.0 | 0.00 | 0.00 | N/A |

### 3.2 形成修改对的 7 个样本（主结果）

| 策略 | 样本 | 至少一次拦截/冻结 | 误拦率（95% Wilson） | 最终 lock | 安全修改被警告 | 冻结人·秒（总和） |
|---|---:|---:|---|---:|---:|---:|
| P0 | 7 | 0 | 0.0% [0.0, 35.4] | 0 | 0 | 0.0 |
| P1 | 7 | 7 | 100.0% [64.6, 100.0] | 5 | 0 | 1,602.5 |
| P2 | 7 | 7 | 100.0% [64.6, 100.0] | 6 | 0 | 1,262.0 |
| P3 | 7 | 3 | 42.9% [15.8, 75.0] | 3 | 5 | 320.6 |
| P4 (G3a) | 7 | 3 | 42.9% [15.8, 75.0] | 3 | 4 | 320.6 |
| P* | 7 | 0 | 0.0% [0.0, 35.4] | 0 | 0 | 0.0 |

P1/P2 的“至少一次拦截/冻结”为 100%，因为它们对每个文件先加锁；最终 lock 分别为 10/23 与 9/23。P3/P4 的冻结人·秒相同，说明 P4 的模型判定没有改变这两个样本集合的冻结时长。

## 4. 检验

- **P1 vs P4**：误拦 discordant 18/0，exact McNemar p = 7.629×10⁻⁶；按仓库重抽样 10,000 次（种子 20261130）的误拦率差值 78.3 个百分点，95% bootstrap 区间 [53.6, 100.0]。
- **P2 vs P4**：误拦 discordant 18/0，exact McNemar p = 7.629×10⁻⁶；差值 78.3 个百分点，95% 区间 [53.6, 100.0]。
- **P3 vs P4**：误拦 discordant 0/0，exact McNemar p = 1；差值 0.0 个百分点，95% 区间 [0.0, 0.0]。

因此，在这批真实安全合并上，P4 相对 P2 的误拦显著更低；但 P4 相对 P3 没有可检测的改进。样本量只有 23（pair 子集 7），区间很宽，检验应视为描述性。

## 5. P4 误拦与警告原因

### 5.1 误拦（最终 lock）

- **s1-0012（yup）**：`same-symbol-concurrent-write`，双方修改同一声明的不同部分。测试全绿，两个改动分别看是兼容的；从修改内容看更像**误拦**。
- **s1-0016（react-hook-form）**：`interface-required-member-incompatible` 与 `syntax-incomplete-final`，一侧给接口增加必需成员，另一侧仍按旧对象结构使用。测试全绿，但接口兼容性确实有风险；这个 block **有一定道理**，不能简单算误判。
- **s1-0018（react-hook-form）**：`same-symbol-concurrent-write`、`referenced-symbol-removed`。两侧都大幅修改 `useForm`/类型声明，测试全绿；从修改内容看更像轨迹块粒度造成的**误拦**。
- **s1-0019（react-hook-form）**：`same-symbol-concurrent-write`、`referenced-symbol-removed`、`merge-only-type-error`。测试全绿，但 `merge-only-type-error` 提示合并后才出现的类型问题；这个 block **可能是合理的**，需要人工复核。
- **s1-0023（routing-controllers）**：`same-symbol-concurrent-write`，双方同时修改 `ActionParameterHandler`。测试全绿，改动是同一方法的不同分支；更像**误拦**。

### 5.2 警告

- **s1-0002（zod）**：`syntax-incomplete-final` 与 T0 `processCreateParams` 接口变化警告。两侧都在改 zod 的错误格式化/类型；测试全绿，警告偏保守，**更像误报**。
- **s1-0003（zod）**：`model-fast` 与 T0 `ParseContext.common`/`typeCache` 接口变化警告。共享类型确实被双方触碰，但测试全绿；警告**可以理解**，但不是必须阻断。
- **s1-0015（zustand）**：`syntax-incomplete-final`、`model-fast` 与 T0 `redux` 接口变化警告。两侧修改 devtools/类型，测试全绿；**更像误报**。
- **s1-0016、s1-0018、s1-0019（react-hook-form）**：除 lock 外还有 `syntax-incomplete-final`、`model-fast` 警告；这些样本的接口/共享符号确实被双方修改，警告**部分合理**，但最终 block 的合理性见 5.1。

`model-unavailable` 在 s1-0019 出现两次，属于深判失败后的降级警告，不应算作模型判断。

## 6. 模型调用与费用

| 项目 | 数量 |
|---|---:|
| G2-v5 快判 HTTP 调用 | 47 |
| G3a 深判 HTTP 调用 | 14 |
| 快判任务 / 成功 | 44 / 44 |
| 深判任务 / 成功 | 44 / 42 |
| P4 回放模型任务 / 成功 | 44 / 42（95.5%） |
| P4 回放缓存缺失 | 0 |
| 录制费用 | 约 0.031 USD |
| 预算 scope | fast 47/300，deep 14/100 |

G3a 有 2 个任务未成功（`model-unavailable`），在 s1-0019 中降级为警告；没有换模型，没有 429。

## 7. 与 RQ1 的对比

RQ1 的合成安全样本上，DAL（P2）与 GreyLock（P4）的最终误拦分别为 **34/94（36.2%）** 与 **8/94（8.5%）**，差距约 27.7 个百分点。

本实验的真实安全合并上：

- 全部 23 个样本：P2 最终误拦 **9/23（39.1%）**，P4 **5/23（21.7%）**，差距约 17.4 个百分点。
- 形成修改对的 7 个样本：P2 **6/7（85.7%）**，P4 **3/7（42.9%）**，差距约 42.9 个百分点。

**结论**：P4 仍然优于 P2，但优势明显小于 RQ1 的合成样本（8.5% vs 21.7%，而不是 8.5% vs 36.2%）。真实安全合并上 P4 的误拦率约为合成样本的 2.5 倍；P3 与 P4 的最终误拦完全相同（5/23），模型没有带来可检测的额外收益。pair 子集上 P4 的 42.9% 远高于 RQ1 的 8.5%，说明“改动相关”的真实合并更容易触发 GreyLock 的保守规则。

## 8. 局限

- 轨迹是合成的：修改内容、文件与测试来自真实合并，但打字时间线与交错顺序由固定种子合成；`typing.chunkCharacters = 32` 是为了让真实大文件可回放而做的块化，和 d1 的逐字符轨迹不完全相同。
- 执行标签依赖仓库测试；测试全绿不等于没有语义冲突。本实验只评估“测试认为安全”的合并上的误拦，不检验冲突检出能力；没有 should block 样本。
- 冻结协议排除了非 `.ts` 的可执行改动与测试配置改动；这会漏掉一些真实场景。
- 数据集只包含被修改文件的 B 快照，不包含完整仓库；跨文件依赖只能通过被修改文件之间的引用体现。
- 形成修改对的样本只有 7 个，统计功效有限；Wilson 区间与 McNemar 检验应视为描述性。
- G3a 深判有 2 个任务未成功（完成率 42/44），相关样本的模型判定可能退化为本地结果。
- 单仓库样本数最多 4 个（17.4%），虽然满足 ≤20%，但仓库间异质性很大。

## 9. 验证

- **E1 主实验缓存回放**：`e1-consistency.json`，P0/P1/P2/P3/P4/P* 全部 `identical`；消融条件 `P4-no-four-state-typecheck` 未重跑，标记 `notReplayed`。E1 的缓存回放结果来自 C2 已验证的 `.test-workspaces/v3-c2/e1-main/results.json.gz`，本次用 `verify-e1.py` 逐样本、逐指标重新核对。
- **新增脚本测试**：`node --experimental-strip-types --test scripts/s1-real/trace.test.ts` 通过（1 个测试）。
- **`pnpm --filter @simplercp/conflict-guard test`**：34/35 个测试文件、327/328 个测试通过。唯一失败的是 `src/adjudication/cli.test.ts` 中的 `adjudication-verify` 集成用例：它在当前环境里启动 `scripts/adjudication-verify.ts` 后长时间无输出（超过 14 分钟），被手动终止，因此不是断言失败。其余测试全部通过；没有出现提示词所说的“缺少 d1-v4 traces 的两个 replay 用例失败”。
- **产品代码 diff**：`git diff b31fd22a..HEAD -- packages/conflict-guard/src apps/server/src` 为空。

## 10. 提交与工作树

本阶段提交：

- `d50627ef` `docs(s1-real): freeze the s1-safe mining protocol`
- `be17d9d8` `feat(s1-real): register the s1-safe journal budget scope`
- `4f356554` `chore(s1-real): align mining with the frozen s1-safe protocol`
- `64c4ccec` `feat(s1-real): add the real safe-merge false-block evaluation`（数据集归档、转换/分析脚本、录制结果、分析结果与本报告）
- 本次补充提交：`.gitignore` 忽略展开的回放结果与数据集展开文件；最终 `git status` 只显示本报告与 `.gitignore` 的补充。

工作树中 `.test-workspaces/` 为忽略目录；`packages/conflict-guard/bench/datasets/s1-safe-v1/manifest.json`、`labels.json`、`traces/` 不提交，完整内容在 `dataset.json.gz` 中。最终 `git status` 在提交后记录于对话摘要。
