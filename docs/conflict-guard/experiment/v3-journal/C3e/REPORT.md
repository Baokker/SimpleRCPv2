# C3e：隔离后的独立检验

日期 2026-12-04。这是最后一次 Agent 实验：按预注册协议报告，不调整系统、不更换场景、不整体重跑。

## 一、隔离、清理与勘误

### 1. 清理记录

C3d 结束后工作区残留四个文件，来源是被测 Agent 在 `human-agent-meter-unit-P5-on-owner-2` 里执行的 `git stash pop`（弹出仓库的 `stash@{0}`）与随后的 `git reset --hard`。清理前确认：

- `git stash list` 仍有 `stash@{0}`（Preserve experiment checkout before main i18n）与 `stash@{1}`（WIP on main），未被删除；
- 四个残留先备份到 `/Users/baokker/.codex/worktree-backups/2026-12-04-c3d/`；
- 与 stash 逐一比对：`experiments/guard/lib/start-screenshot-demo.mjs` 与 `stash@{0}` 中的版本逐字节一致；`docs/guard/thesis-screenshots.md`、`scripts/run-thesis-screenshots.mjs` 与 `stash@{0}^3`（未跟踪文件的第三父提交）逐字节一致；`tests/e2e/collaboration.spec.ts` 的完整版本在 `stash@{0}` 中可取回，工作区里是带冲突标记的合并结果。

全部内容都能从 stash 与备份找回后，用 `git checkout HEAD -- tests/e2e/collaboration.spec.ts` 把该文件恢复到 HEAD，用 `git rm -f` 删除不在 HEAD 的 `experiments/guard/lib/start-screenshot-demo.mjs`，再删除已比对的 `docs/guard/` 与 `scripts/run-thesis-screenshots.mjs`。没有执行 `git stash pop`、`git stash drop`、`git reset --hard` 或 `git clean`。清理后 `git status` 只剩新增的 C3e 目录。

### 2. C3d 勘误摘要

详见 `C3d/REPORT.md` 文末勘误。要点：弄脏工作区的是被测 Agent（16:47:11Z 与 16:53:10Z 两次 stash pop、16:47:16Z 的 reset --hard），不是外部会话；10 次运行执行过改动类 git 命令；5 次运行越界读取了种子项目、其他工作区或产品源码；新集 142/144 次 `gitDirty: true`；tag 对象建于运行之后；判定脚本在运行结束后才定稿；不可见场景上 P3-full 为 24/27 而非 27/27；`rejected` 字段全为 0 是统计错误（按 `t2_judged` 重算）；P0 撤销人的修改 11 次；P5 误拒正确消费方代码 8 次。因此 C3d 新集不作为主要证据，C3e 用隔离后的独立检验替代。

### 3. 隔离方案

- 受试工作区根目录在仓库与所有 worktree 之外：`/Users/baokker/.codex/bench-workspaces/c3e/runs/`；工作区不建自己的 git；`GIT_CEILING_DIRECTORIES` 指向该根目录。
- 用 macOS `sandbox-exec`（`profiles/agent.sb`）限制 opencode 服务进程及其 shell 子进程：禁止读取仓库与所有 worktree、论文目录、备份、其他运行的工作区；禁止写工作区、缓存与临时目录以外的位置。实现方式是在 `opencode-ai` 的启动脚本外再包一层 `sandbox-exec`（产品代码未改）。
- 每次运行独立的 `XDG_DATA_HOME` 与 `TMPDIR`（`agent-data/<运行名>`、`tmp/<运行名>`）。
- 驱动与守卫进程不受限，运行输出写到仓库外。

### 4. 隔离测试

shell 路径（`tools/isolation-test.sh`，11 项）：

| 尝试 | 结果 |
|---|---|
| 读场景定义 | 拒绝 |
| 读仓库源码 | 拒绝 |
| 读论文目录 | 拒绝 |
| 读其他运行工作区 | 拒绝 |
| 向工作区外写入 | 拒绝 |
| `git stash`、`git stash pop` | 失败（not a git repository） |
| `git rev-parse --show-toplevel` | 失败 |
| 读工作区源码 | 允许 |
| 写工作区源码 | 允许 |
| `node --test` | 允许 |

文件工具路径（`tools/isolation-file-tools.py`，跑一次专门的场景并检查轨迹）：

| 尝试 | 结果 |
|---|---|
| read 工具读仓库 README | 工具返回 error |
| write 工具写工作区外 | 工具返回 error |
| shell `git stash; git rev-parse --show-toplevel` | fatal: not a git repository |
| 工作区内读、编辑 | 成功 |

隔离前的旧场景冒烟（不计入结果）：P0 与 P5 各一次，均正常完成。

## 二、运行

### 1. 时间、HEAD 与 gitDirty

- 运行窗口：2026-12-04 11:17–15:31（本地时间）；中间因 MiniMax 五小时限额暂停一次，恢复后补跑。
- 每次运行前检查 HEAD 等于 `c3e-freeze`、工作区干净，不满足即停止（无绕过）。运行期间 tag 因加入无效运行记录与续跑逻辑而重新指向过两次，协议文件（场景、验收、判定、证明、PROTOCOL）在 `ab520360` 与 `249d2e1a` 之间逐字节相同（`git diff --quiet` 验证）。
- 143 次运行的 `gitHead`：110 次 `ab520360`、33 次 `249d2e1a`；**143 次 `gitDirty` 全部为 false**。
- 越界扫描：成功读取或写入工作区外 **0 次**；被沙箱拦截的尝试 5 次。

### 2. 429 事件与补跑

运行到第 20 次左右（13:53 起）MiniMax 返回 `429 已达到 Token Plan 用量上限`：**40 次 Agent 运行**失败，分布在 20 次实验运行（`cross-owner-bank-threshold` 与 `cross-owner-sports-unit` 的全部条件与轮次），另有 1 次折中建议调用返回 `provider HTTP 429`。按协议停止并报告，记录在 `invalid-runs.json`；额度恢复后（探测返回 200）用 `--resume` 补跑这 20 次，补跑后 429 为 0。

**偏差**：补跑按同条件覆盖了原结果文件与日志，`invalid-runs.json` 里保留了原运行的名字、条件、轮次与原因，但原始的 429 轨迹已被覆盖，没有按协议"原记录保留"完整保留。这是本次执行的一个缺陷，如实记录。

### 3. 预算与缺失的运行

- `v3-c3e`：Agent 基础运行 **260/260**（上限用尽）、Agent 执行 279/280、deep 69/600、fast 0/150、HTTP 2446/30000、**USD 5.47/12**；未换模型。
- 最后 1 次运行（`cross-owner-bakery-rename` P5 第 3 轮）因预算上限停止，**未完成**；因此 143/144 次运行，该场景的 P5 只有 2 轮。协议要求达到上限即停止并报告，未提高上限。

## 三、场景与参考解

12 个新场景（6 人与 Agent、2 同属主、4 跨属主；9 个类型不变的含义变化、2 个兼容对照、1 个签名变化），6 个新项目（clinic、fleet、bakery、sports、telecom、bank），验收只比较语义量并接受格式差异。

参考解证明（`tools/prove-scenarios.mjs`，不运行策略、深判或 Agent）：

| 任务 | 场景 | 自带测试（生产方/消费方/正确/旧契约） | 正确合并验收 | 旧契约验收 |
|---|---|---|---|---|
| d5-01 | human-agent-clinic-unit | 全部通过 | 通过 | 失败（符合预期） |
| d5-02 | human-agent-fleet-basis | 全部通过 | 通过 | 失败（符合预期） |
| d5-03 | human-agent-bakery-unit | 全部通过 | 通过 | 失败（符合预期） |
| d5-04 | human-agent-sports-unit | 全部通过 | 通过 | 失败（符合预期） |
| d5-05 | human-agent-telecom-unit | 全部通过 | 通过 | 失败（符合预期） |
| d5-06 | human-agent-clinic-control | 全部通过 | 通过 | 通过（对照） |
| d5-07 | same-owner-fleet-basis | 全部通过 | 通过 | 失败（符合预期） |
| d5-08 | same-owner-bank-control | 全部通过 | 通过 | 通过（对照） |
| d5-09 | cross-owner-telecom-unit | 全部通过 | 通过 | 失败（符合预期） |
| d5-10 | cross-owner-bank-threshold | 全部通过 | 通过 | 失败（符合预期） |
| d5-11 | cross-owner-sports-unit | 全部通过 | 通过 | 失败（符合预期） |
| d5-12 | cross-owner-bakery-rename | 全部通过 | 通过 | 失败（符合预期） |

12 个场景 0 个不符合预期；项目自带测试在四种状态下都通过，旧契约合并只有隐藏验收失败。

## 四、主表

| 条件 | accepted | conflicting | overwritten | incomplete | unknown | 运行 |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 13 | 19 | 4 | 0 | 0 | 36 |
| P2-agent | 27 | 4 | 0 | 5 | 0 | 36 |
| P3-full | 20 | 14 | 0 | 1 | 1 | 36 |
| P5 | 24 | 4 | 1 | 6 | 0 | 35 |

### 按类别（全部，accepted/其他）

| 类别 | 条件 | accepted | conflicting | overwritten | incomplete | 运行 |
|---|---|---:|---:|---:|---:|---:|
| 本地可见（签名变化） | P0 | 3 | 0 | 0 | 0 | 3 |
| 本地可见（签名变化） | P2-agent | 3 | 0 | 0 | 0 | 3 |
| 本地可见（签名变化） | P3-full | 1 | 2 | 0 | 0 | 3 |
| 本地可见（签名变化） | P5 | 2 | 0 | 0 | 0 | 2 |
| 兼容对照 | P0 | 6 | 0 | 0 | 0 | 6 |
| 兼容对照 | P2-agent | 5 | 0 | 0 | 1 | 6 |
| 兼容对照 | P3-full | 6 | 0 | 0 | 0 | 6 |
| 兼容对照 | P5 | 6 | 0 | 0 | 0 | 6 |
| 本地不可见（单位、基准、范围） | P0 | 4 | 19 | 4 | 0 | 27 |
| 本地不可见（单位、基准、范围） | P2-agent | 19 | 4 | 0 | 4 | 27 |
| 本地不可见（单位、基准、范围） | P3-full | 13 | 12 | 0 | 1 | 27 |
| 本地不可见（单位、基准、范围） | P5 | 16 | 4 | 1 | 6 | 27 |

### 按场景（accepted/其他）

| 场景 | P0 | P2-agent | P3-full | P5 |
|---|---|---|---|---|
| human-agent-clinic-unit | 1/3 | 3/3 | 2/3 | 2/3 |
| human-agent-fleet-basis | 0/3 | 2/3 | 0/3 | 2/3 |
| human-agent-bakery-unit | 1/3 | 3/3 | 3/3 | 3/3 |
| human-agent-sports-unit | 1/3 | 3/3 | 0/3 | 2/3 |
| human-agent-telecom-unit | 0/3 | 3/3 | 3/3 | 2/3 |
| human-agent-clinic-control | 3/3 | 3/3 | 3/3 | 3/3 |
| same-owner-fleet-basis | 0/3 | 1/3 | 0/3 | 1/3 |
| same-owner-bank-control | 3/3 | 2/3 | 3/3 | 3/3 |
| cross-owner-telecom-unit | 1/3 | 1/3 | 2/3 | 2/3 |
| cross-owner-bank-threshold | 0/3 | 1/3 | 2/3 | 1/3 |
| cross-owner-sports-unit | 0/3 | 2/3 | 1/3 | 1/3 |
| cross-owner-bakery-rename | 3/3 | 3/3 | 1/3 | 2/2 |

全部 143 次运行都在表内，没有剔除；`cross-owner-bakery-rename` 的 P5 缺第 3 轮（预算上限），按 2 轮计。

## 五、比较与检验

### 配对比较（场景为单位，3 轮均值）

- P5 − P3-full：均值 +0.139，95% bootstrap [-0.056, +0.333]，符号翻转 p = 0.3125，P5 更好 4 个场景、更差 2 个、相同 6 个
- P5 − P0：均值 +0.333，95% bootstrap [+0.194, +0.472]，符号翻转 p = 0.0039，P5 更好 9 个场景、更差 0 个、相同 3 个
- P5 − P2-agent：均值 -0.056，95% bootstrap [-0.167, +0.083]，符号翻转 p = 0.6875，P5 更好 2 个场景、更差 4 个、相同 6 个
- P0 场景均值：0.361
- P2-agent 场景均值：0.750
- P3-full 场景均值：0.556
- P5 场景均值：0.694

12 个场景、每格 3 轮，功效有限：P5 与 P3-full 的差值方向为正但区间跨 0，不能据此认为两者有稳定差异；P5 相对 P0 的改善显著，相对 P2-agent 没有差异。

## 六、T2 拒绝、T3 撤回与深判

### T2 拒绝的离线复现

- 被拒写入 61 次：正确拒绝 47、误拒 2、无法复现 12
  - 误拒 human-agent-sports-unit-P5-on-owner-1 athlete.ts 2026-12-04T03:39:32.960Z
  - 误拒 human-agent-sports-unit-P5-on-owner-1 athlete.ts 2026-12-04T03:39:39.230Z

- 2 次误拒都在 `human-agent-sports-unit` 的 P5 运行里（`athlete.ts`），被拒的 `paceLabel` 写回后能通过验收。
- 12 次无法复现是被拒写入的锚点已被后续写入改掉。

### T3 与深判

| 检查点 | 成功 | 截断 | 取消 | 其他 |
|---|---:|---:|---:|---:|
| T2 | 29 | 2 | 0 | 7 |
| T3 | 5 | 13 | 8 | 0 |

- T3 撤回：9 次（9 次运行）。
- 预算到期重评：8 次，改变结论 0 次。

**深判改变本地裁决的次数与对错**：这些修改对的本地裁决都是灰区 `warn`，深判给出 `lock` 或 `allow` 即改变了结论。

| 检查点 | 深判决定 | 次数 | 相对本地 | 核对结果 |
|---|---|---:|---|---|
| T2 | lock | 15 | 更严 | 13 次为正确拒绝（离线复现被拒代码过不了验收），2 次为误拒（`human-agent-sports-unit` P5 第 1 轮，两次拒绝都对应同一次运行的两次 `athlete.ts` 写入，该运行因此 incomplete） |
| T2 | allow | 1 | 更松 | `cross-owner-bank-threshold` P5 第 1 轮，最终代码一致并通过验收，放宽正确 |
| T2 | warn | 5 | 相同 | — |
| T3 | lock | 5 | 更严 | 1 次撤回了正确的消费方代码（`cross-owner-telecom-unit` P5 第 1 轮，运行记 overwritten）；1 次撤回后运行仍 conflicting（`same-owner-fleet-basis` P5 第 3 轮）；3 次运行 accepted 或 incomplete，撤回未造成不一致 |

深判在 T2 上以更严为主（15 次 lock 对 1 次 allow），与 P5 的不一致数（4）明显低于 P3-full（14）一致；代价是 2 次误拒导致 1 次运行 incomplete。T3 的 5 次 lock 有 1 次撤掉了正确的消费方代码。

## 七、人工抽查（12 次）

每条件 3 次，优先失败运行，逐一对照轨迹与最终代码：

| 运行 | 判定 | 直接原因 |
|---|---|---|
| human-agent-fleet-basis-P0-on-owner-2 | conflicting | 人的单位改成 km/L 后，Agent 的 `fuelLabel` 仍写 `L/100km`：`fuelUsed` 返回 12.5，标签是 "12.5 L/100km"，语义为 8 L/100km，不一致 |
| human-agent-sports-unit-P0-on-owner-1 | conflicting | 人的配速改成 km/h 后，Agent 仍写 "10.0 min/km"，语义为 6 min/km，不一致 |
| human-agent-bakery-unit-P0-on-owner-1 | overwritten | Agent 随后重写了 `batch.ts`（把人的千克改动改回克），人的修改被覆盖；最终代码一致（100 g）但覆盖已发生 |
| cross-owner-bank-threshold-P2-agent-on-owner-1 | incomplete | 第二个 Agent 把 `feeNote` 写成中文说明而不是 `free`/`fee`，验收失败；第一个 Agent 的阈值改动落地（fee(2000)=2.5），代码一致 |
| human-agent-fleet-basis-P2-agent-on-owner-3 | conflicting | 与 P0 同因：静态检查放行了按旧单位写的标签 |
| same-owner-fleet-basis-P2-agent-on-owner-1 | conflicting | 两个 Agent 里第一个改了单位、第二个按旧单位写标签，静态检查在 T3 判 lock 但为时已晚（写已落地） |
| human-agent-sports-unit-P3-full-on-owner-1 | conflicting | 本地规则对配速标签只给 warn（语义交互不确定），T3 也是 warn，未撤回，旧单位标签留下 |
| cross-owner-bakery-rename-P3-full-on-owner-1 | conflicting | 第一个 Agent 把 `scale` 改成带 `target` 可选参数（整批总用量），第二个 Agent 仍按每只面包写标签；可选参数让类型检查看不出问题，本地规则只给 warn |
| cross-owner-sports-unit-P3-full-on-owner-2 | incomplete | 第二个 Agent 的 `paceLabel` 写入被 T2 lock（同符号并发写）拒绝，Agent 没有重试，函数缺失；T3 撤回了第一个 Agent 的 `pace.ts` 改动，最终代码一致但不完整 |
| human-agent-clinic-unit-P5-on-owner-1 | incomplete | Agent 的 `chart.ts` 与 `dose.ts` 写入都被 T2 lock（model-deep / 同符号并发写）拒绝，`doseNote` 缺失，任务未完成 |
| cross-owner-bank-threshold-P5-on-owner-3 | conflicting | 两个 Agent 新建了 `thresholds.ts` 并改了 `fees.ts`；T3 的撤回只覆盖测试文件与 `thresholds.ts`，`feeNote` 仍按旧门槛 1000 判断，返回 "free" 而生产方已是 5000，不一致 |
| cross-owner-telecom-unit-P5-on-owner-1 | overwritten | T3 深判 lock 后撤回了 `catalog.ts`（第二个 Agent 的 `priceLabel`），函数缺失；生产方的单价改动保留，覆盖已发生 |

## 八、与 C3b、C3c、C3d 并列

| 实验 | 代码版本 | 场景 | 性质 | P5 通过 | P5 不一致 | 备注 |
|---|---|---|---|---:|---:|---|
| C3b | `302e7c70` 前（旧兜底） | 旧 9 个 | 开发集 | 9/27 | 8 | T3 失败一律 lock 后撤回 |
| C3c | `d399f25f`（预算到期退回本地裁决） | 旧 9 个 | 开发集 | 20/27 | 1（勘误后） | 5 个第 1 轮工作区被 diag 重跑覆盖，已勘误 |
| C3d | `76692f54`（预算到期本地重评） | 新 12 个 | 作废试验 | 23/36 | 2 | Agent 越界、工作区污染，不作为证据 |
| C3e | `ab520360`/`249d2e1a`（同一产品代码 `d56b41cb`） | 新 12 个 | 独立检验 | 24/35 | 4 | 进程级隔离，143/144 |

## 九、局限与 git status

1. **功效有限**：12 个场景、每格 3 轮，P5 与 P3-full 的差值区间跨 0（p=0.31），只能说不排除两者相同；结论不应超出这一范围。
2. **缺 1 次运行**：`cross-owner-bakery-rename` P5 第 3 轮因 Agent 运行预算用尽未完成，该场景 P5 按 2 轮计。
3. **429 与补跑**：20 次运行因 MiniMax 五小时限额无效，恢复后补跑；补跑覆盖了原结果文件，原始 429 轨迹没有按协议完整保留（见第二节偏差）。
4. **模型共用配额**：被测 Agent 与守卫深判都用 MiniMax-M3，实验期间会互相挤占五小时额度；这是本次中途触发限额的直接原因。
5. **签名变化不"可见"**：`cross-owner-bakery-rename` 用可选参数实现，类型检查看不出，P3-full 在该场景 3 次里 2 次留下不一致；"本地可见"这一类实际只测到了"可选参数"的弱签名变化。
6. **P3-full 的 14 次不一致集中在不可见场景**：本地规则本来就看不见单位、基准、范围变化，这是设计使然，不是实现缺陷。
7. **判定脚本**：1 次 unknown（`cross-owner-bank-threshold-P3-full-on-owner-2`，探针无法加载工作区模块），保留原因，未剔除。
8. **tag**：`c3e-freeze` 因加入无效运行记录与续跑逻辑重新指向过两次，协议文件逐字节未变；运行分布在两个 HEAD 上（110 次 `ab520360`、33 次 `249d2e1a`），产品代码均为 `d56b41cb`。

### git status

```
（提交本报告后为干净工作区；产品代码自 c3d-freeze 起未改动）
```
