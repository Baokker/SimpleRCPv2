# 阶段 A 第一段（infra-aborted，已保留）

- 计划：R1-T01..R1-T04 × C1/C2/C1s/C1-NT500/C2-NT500 × 3 = 60 次。
- 完成：`R1-T01-C1s-1` 一次，但它是旧 C1s 选择逻辑且 Agent 修改了 AGENTS.md，已标记 `excluded`，不计入正式结果。
- 其余运行标记为 `infra-aborted`，与 `quota-aborted` 一样允许补跑，不算 Agent 失败。

| key | 状态 | 费用 CNY | 备注 |
| --- | --- | ---: | --- |
| R1-T01-C1s-1 | excluded | 1.2097 | 旧 C1s 逻辑；AGENTS.md 被修改 |
| R1-T01-C1-1 | infra-aborted | 1.9317 | 13+ min；AGENTS.md 编辑循环；手动取消 |
| R1-T01-C2-1 | infra-aborted | 0.9804 | trace 有 idle/assistant_message/usage_summary，但 run 状态未变终态 |
| R1-T01-C1-NT500-1 | infra-aborted | 2.0908 | 同上；AGENTS.md +27 行 |
| R1-T01-C2-NT500-1 | infra-aborted | 0 | 未开始 |

## settle 挂起原因（结论）

1. `settle` 路由调用 `agentRuns.awaitRunIdle`，后者要求 run 已经是 `completed/failed/cancelled`，并等待该 session 的 runtime 操作锁。
2. C2 与 C1-NT 的 trace 已经出现 `opencode.session.idle`、`assistant_message`、`usage_summary`，说明 Agent 已给出最终回答；但服务端 run 状态仍是 `running`，因此 `settle` 拒绝/挂起，客户端等待超时。
3. C1 的 trace 有 132 条 `opencode.message.updated`、4367 条 delta、8 次 `agent_write`、33 次 session diff，并在 13 分钟后才被手动取消；Agent 在编辑 `AGENTS.md` 并反复跑测试，放大了轮次。
4. 服务端全局 `maxConcurrentRuns` 为 3，而客户端并发 4；C2 可能被 C1 系列占满槽位而长时间排队/饥饿。
5. 服务端日志显示直接崩溃原因：`cancelRun` 调用 OpenCode `/session/:id/abort` 时 fetch 失败（`ECONNRESET`），该错误未被捕获，Node 进程退出；进程退出后 run 状态停留在 `running`，后续 `settle` 等待终态而挂起。
6. 因此问题是“长轮次（AGENTS.md 编辑放大）+ 全局并发槽 3 导致 C2 饥饿 + 取消时 OpenCode abort 连接重置使服务端崩溃 + settle 等待终态”的叠加。修正为：OpenCode 禁止编辑 AGENTS.md、并发 2、20 分钟硬超时、终态未落库时按超时处理；并在 `cancelRun` 捕获 runtime cancel 失败，写 `run_cancel_warning` 而不是崩溃。

## 原始记录

`raw/<key>/` 保留 `started-run.json`、`infra-aborted.json`/`excluded-c1s-old.json`、项目与知识配置；C1s 另有 `workspace.patch`。未提交工作区快照。
