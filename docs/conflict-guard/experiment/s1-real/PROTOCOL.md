# S1-safe 冻结枚举与标签规则

- 版本：`s1-safe-protocol-v1`
- 日期：2026-11-30
- 状态：**冻结。本文件单独提交后不再修改；后续挖掘、转换、运行只按本文件执行。**
- 适用数据集：`packages/conflict-guard/bench/datasets/s1-safe-v1`
- 适用实验：`docs/conflict-guard/experiment/s1-real/REPORT.md`

## 1. 目标

第一阶段（`PILOT.md`）没有找到 should block 场景。第二阶段只评估**真实安全合并上的误拦**：在双方改动分别通过测试、自动合并结果也通过测试的合并上，比较 P0、P1、P2、P3、P4（G3a）、P* 的误拦、警告与冻结。

所有样本的真值都是 `allow`。本实验不检验冲突检出能力，也不使用 should block 样本。

## 2. 仓库入选条件

一个仓库必须同时满足：

1. 宽松许可证：MIT、Apache-2.0、BSD-2-Clause、BSD-3-Clause 或 ISC。许可证以仓库根 `LICENSE` 与 `package.json` 的 `license` 字段为准，记录在数据清单中。
2. 单包仓库：根目录有 `package.json`，没有 `workspaces` 字段，没有 `packages/*` 多包布局。历史提交可以是单包、当前 HEAD 变成 monorepo 的仓库，只要样本的 `B` 是单包即可。
3. 规模：在样本的合并基 `B` 上，排除 `test/`、`tests/`、`__tests__/`、`spec/`、`docs/`、`website/`、`examples/` 后，`.ts` 源码不超过 20,000 行。按 `B` 而不是 HEAD 统计；HEAD 超限但 `B` 不超限的仓库可以入选。
4. 单元测试：`B` 的 `package.json` 中至少有一个可执行的单元测试脚本（`test`、`test:unit`、`test:spec`、`test:source`、`testonly`、`vitest`、`jest`、`mocha`、`ava` 等）。测试必须在 240 秒内完成。
5. 安装安全：`package.json` 不含 `preinstall`、`install`、`postinstall`。含 `prepare` 的仓库只在 `--ignore-scripts` 下安装，不执行 `prepare`。

候选仓库清单固定为 `scripts/s1-real/repos.json` 中在协议提交时存在的条目。新增仓库必须另开协议版本，不能在本版本下追加。

## 3. 合并提交遍历

对每个仓库：

- 使用 `git log --merges -n 400 --format=%H%x09%cI%x09%s`，按提交日期从新到旧取最多 400 个合并提交；不使用 `--first-parent`，因此包含 feature branch 上的合并。
- 只接受恰好两个父提交的合并。
- 时间窗口：合并提交日期不早于 2015-01-01。
- 计算 `B = git merge-base P1 P2`；`B == P1` 或 `B == P2` 的单边合并跳过。
- 用 `git merge-tree --write-tree P1 P2` 重做文本合并。退出非零、输出不是 40/64 位十六进制树对象、或文本冲突的合并跳过。`A` 是这棵自动合并树，不是仓库里实际提交的 `M`。
- 每个仓库最多取 12 个最终样本；超过时按第 6 节抽样。

## 4. 范围筛选

对每一侧计算 `git diff B P1` 与 `git diff B P2`：

1. 双方都必须至少修改一个 `.ts` 文件。`.tsx`、`.js`、`.mjs`、`.cjs`、`.json` 不计入“双方修改都在 `.ts` 文件中”的条件。
2. 每侧 `.ts` 改动行数（`git diff --numstat` 的 added + deleted）之和不超过 300；两侧合计不超过 300。
3. 每侧修改的符号不超过 10 个。符号由 TypeScript AST 取“包含改动行的最小命名声明”（函数、类、接口、类型、枚举、方法、属性、变量、构造器），统计唯一名字。
4. 非 `.ts` 文件作为未建模上下文记录，不参与回放；`package.json`、lockfile、文档、CI、图片等不进入轨迹。若非 `.ts` 改动包含 `tsconfig*.json`、`jest.config*`、`vitest.config*`、`.mocharc*` 或测试运行器配置，则排除该场景，因为执行环境会变化。
5. 文本合并必须干净；`A` 必须存在。

## 5. 执行标签

对 `B`、`P1`、`P2`、`A` 四个版本各运行 3 次 `tsc` 和 3 次测试。

### 5.1 安装

每个场景在 `B` 上单独安装依赖，使用 `--ignore-scripts`：

- 有 `package-lock.json`：`npm ci --ignore-scripts --legacy-peer-deps`；失败时回退 `npm install --ignore-scripts --legacy-peer-deps --before <B 日期>`。
- 有 `yarn.lock`：`yarn install --ignore-scripts --frozen-lockfile --non-interactive`；旧 lockfile 中 `registry.npm.taobao.org` 在 scratch 副本中改写为 `registry.npmjs.org`；失败时回退 `npm install --before <B 日期>`。
- 有 `pnpm-lock.yaml`：`pnpm install --ignore-scripts --frozen-lockfile`；失败时回退 `npm install --before <B 日期>`。
- 没有 lockfile：`npm install --ignore-scripts --legacy-peer-deps --before <B 日期>`。
- 安装超时 300 秒。安装失败记 `install-failed` 并排除。

### 5.2 测试命令

- 优先取 `B` 的 `package.json` 中的单元测试脚本，顺序为 `test:unit`、`test:spec`、`test:source`、`testonly`、`test:vitest`、`vitest`、`jest`、`mocha`、`ava`、`unit`、`test`、`test:ci`。
- 该脚本在 `B/P1/P2/A` 四个版本中的文本必须完全一致；不一致记 `test-command-changed` 并排除。
- 例外：`immer` 固定使用 `./node_modules/.bin/jest`，因为仓库的 `test` 还包含 `test:build` 与 `test:flow`，后者需要构建产物和 Flow，不属于单元测试。
- 测试超时 240 秒；`tsc` 超时 90 秒。
- 测试环境固定 `TZ=UTC`、`CI=true`、`NO_COLOR=1`、`FORCE_COLOR=0`、`COREPACK_ENABLE_PROJECT_SPEC=0`。

### 5.3 类型检查

- 命令为 `tsc --noEmit --skipLibCheck -p <config>`。
- `config` 从 `B` 的 `build`、`typecheck`、`check` 脚本中的 `tsc -p/--project` 推断；候选顺序为脚本中出现的 config、`tsconfig.build.json`、`tsconfig.prod.json`、`tsconfig.prod.cjs.json`、`tsconfig.cjs.json`、`tsconfig.json`。
- 在 `B` 上逐个探测，选第一个能通过的 config；四个版本共用同一个 config。
- 若没有 config 能通过，记 `invalid-baseline` 并排除。

### 5.4 标签

- 三次结果不一致、`B` 失败、或 `P1`/`P2` 单独失败：排除。
- 四个版本都通过：`should allow`。
- `A` 失败而另外三个版本通过：`should block`（本实验不预期出现；若出现，单独记录并排除出安全数据集）。

## 6. 抽样与停止规则

1. 所有通过范围筛选且四版本都通过的 `should allow` 进入候选池。
2. 每个仓库最多 12 个样本；超过时按固定种子 `20261130` 做分层随机抽样（按仓库分层，仓库内按合并提交哈希排序后随机）。
3. 目标：40–60 个**形成修改对**的 should allow 样本，来自至少 10 个仓库，单个仓库不超过总数的 20%。
4. 是否形成修改对只看转换后的 P3（k=2）回放：`replayTrace(trace, {policy:"P3", k:2, seed, initialFiles})` 的 `result.pairs.length > 0`。该判断只用于决定挖掘何时停止，不读取 P2、P4 或任何模型结果。
5. 若候选池不足 40 个形成修改对的样本，使用全部候选并如实报告缺口；不得为了凑数放宽第 4 节的范围筛选，也不得根据 P2/P4 的结果增删样本。
6. 不形成修改对的 should allow 样本保留在数据集中，作为次要结果报告。

## 7. 轨迹转换

1. 数据集格式与 `d1-v4` 相同：`manifest.json`、`labels.json`、`excluded.json`、`traces/`、`dataset.json.gz`、`archive-sha256.json`。
2. 项目快照取 `B`。数据集中只包含被修改的 `.ts` 文件（两侧并集）的 `B` 内容；`leftOnly` 为这些文件的 `P1` 内容，`rightOnly` 为 `P2` 内容，`merged` 为 `A` 内容。不提交完整仓库。
3. 轨迹用与 `scripts/bench-generate.ts` 相同的打字节奏合成：字符间隔为四次均匀采样之和生成的对数对称分布（中位数约 150 ms，范围 65–350 ms），每 24 个字符采样一次 1800–7000 ms 的思考停顿，两侧起始时间差在 0–60 秒内随机。
4. 为了在真实大文件上保持回放可执行，轨迹按连续字符块写入：每块最多 32 个字符；时间戳仍按逐字符节奏累计，块内字符数计入打字进度。该块大小写入清单的 `typing.chunkCharacters`，并在报告中说明。
5. 随机种子固定为 `20261130`，写入清单。
6. 数据集清单记录：仓库名、许可证、`B/P1/P2/A` 提交号、合并提交、合并日期、修改文件、每侧符号数与行数、四个版本的测试输出摘要、是否形成修改对、P3 的 pair 数。

## 8. 运行与模型预算

1. 策略：`P0,P1,P2,P3,P4,P*`。
2. P4 使用 G3a：先对灰区修改对录制 G2-v5 快判（Jev `jev-1.13.0`，经 `TYPESAFE_PROXY_URL` 代理），再录制 G3a；深判为 MiniMax-M3。
3. 预算 scope：`s1-safe`，在 `docs/conflict-guard/experiment/v3-journal/budget.json` 登记，快判上限 300、深判上限 100。不得使用 v2 冻结预算。
4. 缓存目录：`docs/conflict-guard/experiment/s1-real/model-cache`；按 `artifact-storage.md` 决定是否提交压缩归档。
5. 遇到 429 立即停止，报告已完成部分；不换模型。
6. 先用缓存回放全部策略，再对 P4 用同一份缓存重复回放一次，确认结果一致。

## 9. 分析

所有样本真值为 `allow`，因此不报告平衡准确率与 late notice。报告：

- 主指标：误拦率 = 被至少一次拦截或冻结的样本比例，Wilson 95% 区间。
- 安全修改被警告的比例。
- 每个样本的冻结人·秒（中位数、总和）、每小时的冻结与警告次数。
- 本地决定比例与模型调用次数。
- P2 与 P4 的误拦 exact McNemar；P1 与 P3 各与 P4 比较一次。
- 误拦率差值按仓库重抽样 bootstrap 10,000 次，种子 `20261130`。
- 分别报告“形成修改对”的样本（主结果）与全部样本。
- P4 每次误拦与警告的规则/模型理由，并判断从修改内容看是否合理。

## 10. 验证

- 用缓存回放重跑 E1 主实验，与 `docs/conflict-guard/experiment/v2/E1-human/e1-holdout.json` 逐项一致。
- `pnpm --filter @simplercp/conflict-guard test` 通过（已知缺少 d1-v4 traces 的两个 replay 用例除外）。
- `git diff b31fd22a..HEAD -- packages/conflict-guard/src apps/server/src` 为空。

## 11. 复用第一阶段标签

第一阶段已标为 `should allow` 的场景，如果满足本协议第 2–5 节，可以复用四版本 3 次运行的标签证据；在清单中记录 `labelSource: "pilot"` 与原始 JSONL 路径。若第一阶段的安装或测试命令与本协议不一致，必须按本协议重跑，不能复用。

## 12. 不修改的内容

- 不修改 `packages/conflict-guard/src` 与 `apps/server/src` 中的产品代码、规则、阈值、提示词。
- 不修改 `d1-v1` 到 `d1-v4` 的数据集与回放结果。
- 不 push。
