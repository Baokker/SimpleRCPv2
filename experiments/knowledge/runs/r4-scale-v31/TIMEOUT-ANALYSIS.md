# Timeout 归因与重跑说明

## 总数

18/636（2.8%）为 `timeout`。按 trace 与 run.json 分为四类。

## 1. Agent 已完成、仅结算/usage 超时（4 条）

`R2-T02-C2-1`、`R2-T04-C1-2`、`R2-T04-C2-2`、`R2-C02-C1s-2`

- trace 已有 `assistant_message` 和 `usage_summary`，`timeoutFinal:true`，工作区已照常判定。
- 功能结果有效；缺的是 `usage`/费用，不是 Agent 没做完。
- 不需要为功能结果重跑；只需从 trace/run.json 回填 usage。

## 2. 基础设施/无 trace（3 条）

`R2-T06-C2-1`、`R2-T06-C1-NT500-1`、`R2-T06-C2-NT500-1`

- raw 只有 `failure.json`，没有完整 trace，属于服务端/项目目录问题，不是模型或配置。
- 应作为 `infra-aborted` 重跑。

## 3. 明确的 provider/网络超时（2 条）

`R2-T06-C1-NT500-2`、`R2-T06-C2-2`

- 前者 trace 明确记录 `Provider response headers timed out after 300000ms`。
- 后者 33 分钟只有 44 个事件，长期无有效输出，疑似 provider 停顿。
- 属于网络/服务侧，不是知识库配置；应重跑。

## 4. 20 分钟边界或真实长任务（9 条）

`R2-T02-C1s-1`、`R1-C01-C1s-2`、`R2-T05-C1-3`、`R2-T05-C1s-3`、`R2-T05-C2-NT500-3`、`R2-T05-C1-NT500-3`、`R2-T08-C1s-2`、`R2-T08-C1s-3`、`B/R2-T06-C2-1`

- 其中 8 条在 20–24 分钟时出现 `opencode.session.idle` + `usage_summary`，属于“刚好超过 20 分钟硬超时”的边界情况；`R2-T02-C1s-1` 在 20 分钟时仍在生成（10,567 个事件）。
- 这些不是配置错误，但也不能全部归为网络；一部分是任务本身长、Agent 轮次多。
- 重跑可能变成成功，也可能再次 timeout。

## 重跑原则

- **主结果保持不变**：主分析仍按“20 分钟 timeout = Agent 失败”计算，避免用重跑替换失败样本。
- **单独做敏感性分析**：重跑 14 条 `timeoutFinal:false`（第 2、3、4 类），写到 `formal/timeout-rerun-a`（500）和 `formal/timeout-rerun-b`（40），不覆盖主结果。
- 第 1 类只回填 usage，不重跑。
- 报告时同时给出主结果和“timeout 重跑后”的结果；若多数任务发生变化，明确说明。

## 当前重跑进度

- 已完成 1 条：`R2-T05-C1-3` 重跑后 joint success（主结果是 timeout）。
- 在途 2 条已暂停并标记 `infra-aborted`；其余 11 条未开始。
- 阶段 B 的 `R2-T06-C2-1` 尚未重跑。
