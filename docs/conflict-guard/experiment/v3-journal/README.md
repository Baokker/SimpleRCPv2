# 期刊补充实验（v3-journal）

第 1 轮审稿提出的补充实验 C2 到 C5 的结果目录。每项实验一个子目录，内含 `REPORT.md`、逐次运行的结果与复算脚本。`v2/` 下的材料保持不变。

| 编号 | 内容 | 状态 |
|---|---|---|
| C2 | RQ1 主实验的重复运行（三轮缓存回放，不调用模型） | 完成，见 [C2/REPORT.md](C2/REPORT.md) |
| C3 | Agent 场景中判定方式的消融（P2-agent、P3） | 完成，见 [C3/REPORT.md](C3/REPORT.md) |
| C3b | 五条件同驱动对照（重跑 P0、P5，新增 P3-full） | 完成，见 [C3b/REPORT.md](C3b/REPORT.md) |
| C3b-diag | P5 深判在 T3 截断与取消的成因诊断 | 完成，见 [C3b-diag/REPORT.md](C3b-diag/REPORT.md) |
| C3c | 修正 T3 兜底后重跑 P5 | 完成，见 [C3c/REPORT.md](C3c/REPORT.md) |
| C4 | 替换 fast judge 重做 RQ2 | 未开始 |
| C5 | 语义型的人与 Agent 场景 | 未开始 |

## 预算

[budget.json](budget.json) 按 scope 登记每项实验的调用上限。`packages/conflict-guard/scripts/journal-budget.ts` 只读取该文件，不做 v2 冻结比对（v2 的冻结提交在历史清理后已不在对象库中，见 [history-commit-map.txt](../history-commit-map.txt)）。运行入口通过默认关闭的 `--budget-scope <scope>` 选项启用它：

```sh
ADJUDICATION_BUDGET_SCOPE=v3-c2 pnpm --filter @simplercp/conflict-guard replay:run \
  --budget-scope v3-c2 ...其他参数同 run-holdout.sh
```

- 不指定 `--budget-scope` 时行为与原来完全一致，仍走 `createExperimentBudget` 的冻结检查。
- scope 必须先在 `budget.json` 登记，未登记会直接终止。
- 真实 HTTP 请求按 fast/deep 计数并受上限约束；缓存命中不计数。
- 用量写入 `.test-workspaces/conflict-guard-v3-journal-<scope>.json`（不提交）。

## 缓存

E2 三轮的模型缓存没有提交到 git，保存在原实验的旧检出，使用前复制到 `.test-workspaces/` 并校验哈希，做法见 [C2/REPORT.md](C2/REPORT.md) 与 [artifact-storage.md](../artifact-storage.md)。

## 数据集

`packages/conflict-guard/bench/datasets/d1-v4` 只提交了 `dataset.json.gz` 与哈希。展开文件（`manifest.json`、`labels.json`、`excluded.json`、`traces/`）被 git 忽略，运行前按需恢复：

```sh
cd packages/conflict-guard
node --experimental-strip-types scripts/data-artifacts.ts --dataset bench/datasets/d1-v4 --restore
```
