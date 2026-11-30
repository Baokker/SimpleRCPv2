# S1 真实语义冲突挖掘：可行性试点报告

- 状态：**第一阶段完成，等待作者确认；未进入第二阶段，未调用任何模型。**
- 分支：`paper/greylock`
- 工作树：`/Users/baokker/.codex/worktrees/greylock/SimpleRCPv2`
- 日期：2026-11-30
- 结论先行：在 31 个 TypeScript 仓库、3,146 个合并提交、55 个可执行场景上，得到 **20 个 should allow、0 个 should block**。should block 少于 10，按提示词要求不自行改变方案，下面给出备选方案，等待作者选择。

## 1. 目标与口径

本试点要回答两个问题：

1. 能否以合理成本从真实 TypeScript 项目的合并历史中得到 20 个以上带执行标签的样本？
2. 其中能否得到足够多的 should block 样本，支撑第二阶段转换与回放？

标签口径与 RQ1 一致：对合并提交 `M` 取父提交 `P1`、`P2` 和合并基 `B = git merge-base P1 P2`，用 `git merge-tree --write-tree P1 P2` 重新做一次文本合并，得到自动合并树 `A`（不是仓库里实际提交的 `M`）。在 `B/P1/P2/A` 四个版本上各运行 3 次 `tsc` 与测试：

- 三次结果不一致、`B` 失败、或 `P1`/`P2` 单独失败：排除。
- `A` 失败而另外三个版本都通过：**should block**。
- 四个版本都通过：**should allow**。
- `A` 的类型检查失败记为 `typecheck`；只有测试失败记为 `runtime-only`。

## 2. 仓库筛选

### 2.1 条件

- TypeScript 源码，宽松许可证（MIT、Apache-2.0、BSD、ISC）。
- 单包、规模适中（源码 2 万行以内），避免 monorepo。
- 有可运行的单元测试（`npm test`、`vitest`、`jest`、`node --test`、`mocha`）。
- 合并提交多，优先最近仍有合并活动的项目。
- `package.json` 的 `scripts` 中不能有 `preinstall`/`install`/`postinstall` 等可疑生命周期脚本；安装一律使用 `--ignore-scripts`。

### 2.2 候选与排除

实际筛选了 31 个仓库（见 `scripts/s1-real/repos.json`）。最初还检查过 `inversify/InversifyJS`、`sinclair/typebox`、`fastify/find-my-way`、`SamVerschueren/listr2`，克隆失败或仓库结构不符合单包条件，未进入候选。

源码行数（HEAD，排除 test/spec/docs 目录）用于规模判断。超过 2 万行的仓库（`zod` 49k、`rxjs` 49k、`firebase-admin` 32k、`fp-ts` 64k、`date-fns` 107k、`ts-proto` 194k）**不符合原始筛选条件**；它们只用于探索“更多合并场景是否能提高 block 产出”，在第二阶段正式数据集中应排除。`zod` 和 `rxjs` 的历史合并基多数处于单包时期，因此仍被纳入探索。

许可证：除 `node-cron` 为 ISC 外，其余为 MIT 或 Apache-2.0；ISC 属于宽松许可证，已在清单中记录。

## 3. 挖掘与标签实现

新增脚本：

- `scripts/s1-real/mine.ts`：枚举合并提交、做范围筛选、重做文本合并、安装依赖、执行四版本标签。
- `scripts/s1-real/summarize.ts`：汇总 JSONL 结果。
- `scripts/s1-real/repos.json`：仓库清单、许可证、测试命令。
- `scripts/s1-real/README.md`：运行说明。

未修改 `packages/conflict-guard/src` 中的任何产品代码、规则、阈值或提示词。

### 3.1 合并场景

- 从仓库的 `git log --merges` 取最近的合并提交，默认最多 400 个。
- 只保留恰好两个父提交的合并；`B == P1` 或 `B == P2` 的单边合并跳过。
- `git merge-tree --write-tree P1 P2` 退出非零或输出不是树对象时，视为文本冲突并跳过。
- 使用自动合并树 `A`，不使用实际提交 `M`。

### 3.2 范围筛选

对每一侧计算 `git diff B P1` 与 `git diff B P2`：

- 双方都必须至少修改一个 `.ts` 文件。
- 非 `.ts` 文件只作为“未建模上下文”记录；其中 `package.json`、lockfile、文档、CI、图片等不参与回放。这个口径比“所有改动文件都必须是 `.ts`”宽，原因是 `P1` 的 diff 会包含主干上其他人的文档/依赖改动，严格执行会让几乎所有真实合并被排除。
- 每侧 `.ts` 改动行数（added + deleted）总和不超过 300。
- 每侧修改的符号不超过 10 个。符号由 TypeScript AST 取“包含改动行的最小命名声明”（函数、类、接口、类型、枚举、方法、属性、变量），统计唯一名字。
- 文本冲突场景不计入。

### 3.3 执行环境

真实仓库的依赖会随提交时间漂移，因此没有复用 HEAD 的 `node_modules`，而是**每个场景在 `B` 上单独安装**：

- 有 `package-lock.json`：`npm ci --ignore-scripts --legacy-peer-deps`。
- 有 `yarn.lock`：`yarn install --ignore-scripts --frozen-lockfile`；旧 lockfile 中指向已过期 `registry.npm.taobao.org` 的 URL 会在 scratch 副本中改写为 `registry.npmjs.org`。
- 有 `pnpm-lock.yaml`：`pnpm install --ignore-scripts --frozen-lockfile`。
- 没有 lockfile：`npm install --ignore-scripts --legacy-peer-deps --before <B 的提交日期>`，让依赖范围解析到当时的版本，避免 2018 年的代码被 2026 年的 `@types` 破坏。
- 所有安装都在 `.test-workspaces/s1-mining/` 的 scratch worktree 中进行，不提交第三方源码。

测试命令优先取 `B` 的 `package.json` 中声明的单元测试脚本（`test:unit`、`test:spec`、`test:source`、`testonly`、`vitest`、`jest`、`mocha`、`ava`、`test`），并要求该脚本在 `B/P1/P2/A` 四个版本中完全一致；不一致则排除。`immer` 使用显式 override：只跑 `jest`，因为仓库声明的 `test` 还包含 `test:build` 与 `test:flow`，后者需要构建产物和 Flow，不属于单元测试。

`tsc` 使用 `tsc --noEmit --skipLibCheck -p <config>`。config 从 `B` 的 build/typecheck 脚本推断（如 `tsconfig.build.json`、`tsconfig.prod.json`、`tsconfig.cjs.json`），并在 `B` 上逐个探测，选第一个能通过的；四个版本共用同一个 config。这是对“`tsc --noEmit`”的必要适配：很多真实仓库的默认 `tsconfig.json` 比它的 build 配置更严格，直接在 `B` 上就会失败。

每个版本运行 3 次 `tsc` 和 3 次测试；任一版本三次结果不一致则排除。测试和 `tsc` 都有超时（测试 240 秒，`tsc` 90 秒）。

## 4. 筛选漏斗

一次统一的 dry-run（每个仓库最多 400 个合并，当前脚本与范围规则）得到：

| 步骤 | 数量 | 占全部合并 |
|---|---:|---:|
| 遍历的合并提交 | 3,146 | 100% |
| 单边合并（`B == P1` 或 `B == P2`） | 1,748 | 55.6% |
| 至少一侧没有 `.ts` 改动 | 832 | 26.4% |
| 文本冲突 | 15 | 0.5% |
| 超过 300 行 | 333 | 10.6% |
| 单侧超过 10 个符号 | 128 | 4.1% |
| 其他（无合并基、非双父、merge-tree 失败） | 9 | 0.3% |
| **范围筛选通过** | **49** | **1.6%** |

逐仓库：

| Repository | License | Merges | One-sided | No .ts on a side | Text conflict | >300 lines | >10 symbols | Other | Scope pass |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| ReactiveX/rxjs | Apache-2.0 | 400 | 175 | 61 | 0 | 136 | 11 | 0 | 16 |
| colinhacks/zod | MIT | 315 | 118 | 88 | 7 | 55 | 27 | 1 | 7 |
| casbin/node-casbin | Apache-2.0 | 128 | 92 | 14 | 1 | 6 | 8 | 1 | 5 |
| firebase/firebase-admin-node | Apache-2.0 | 45 | 1 | 16 | 0 | 13 | 8 | 2 | 5 |
| react-hook-form/react-hook-form | MIT | 37 | 11 | 14 | 1 | 2 | 5 | 0 | 4 |
| gcanti/fp-ts | MIT | 71 | 40 | 6 | 0 | 20 | 1 | 0 | 3 |
| jeffijoe/awilix | MIT | 133 | 116 | 15 | 0 | 0 | 0 | 0 | 2 |
| typestack/class-validator | MIT | 42 | 27 | 7 | 0 | 2 | 3 | 0 | 2 |
| ajv-validator/ajv | MIT | 400 | 209 | 156 | 0 | 13 | 21 | 0 | 1 |
| immerjs/immer | MIT | 237 | 114 | 100 | 4 | 7 | 7 | 0 | 1 |
| typestack/class-transformer | MIT | 58 | 30 | 13 | 1 | 7 | 6 | 0 | 1 |
| typestack/routing-controllers | MIT | 154 | 64 | 30 | 0 | 38 | 15 | 0 | 1 |
| typestack/typedi | MIT | 24 | 16 | 4 | 0 | 2 | 1 | 0 | 1 |
| date-fns/date-fns | MIT | 152 | 75 | 73 | 0 | 1 | 0 | 3 | 0 |
| express-validator/express-validator | MIT | 135 | 104 | 31 | 0 | 0 | 0 | 0 | 0 |
| gcanti/io-ts | MIT | 12 | 11 | 1 | 0 | 0 | 0 | 0 | 0 |
| gvergnaud/ts-pattern | MIT | 110 | 60 | 37 | 0 | 6 | 5 | 0 | 0 |
| ianstormtaylor/superstruct | MIT | 23 | 18 | 5 | 0 | 0 | 0 | 0 | 0 |
| MichalLytek/type-graphql | MIT | 38 | 33 | 4 | 0 | 1 | 0 | 0 | 0 |
| microsoft/tsyringe | MIT | 2 | 1 | 1 | 0 | 0 | 0 | 0 | 0 |
| node-cron/node-cron | ISC | 153 | 85 | 62 | 0 | 1 | 3 | 1 | 0 |
| node-saml/node-saml | MIT | 76 | 26 | 48 | 0 | 1 | 0 | 1 | 0 |
| panva/openid-client | MIT | 15 | 10 | 5 | 0 | 0 | 0 | 0 | 0 |
| sindresorhus/globby | MIT | 5 | 3 | 2 | 0 | 0 | 0 | 0 | 0 |
| stephenh/ts-proto | Apache-2.0 | 18 | 13 | 0 | 0 | 5 | 0 | 0 | 0 |
| supermacro/neverthrow | MIT | 309 | 263 | 30 | 1 | 10 | 2 | 0 | 0 |
| testing-library/jest-dom | MIT | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| unjs/h3 | MIT | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| unjs/ofetch | MIT | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 |
| vega/ts-json-schema-generator | MIT | 13 | 4 | 7 | 0 | 0 | 2 | 0 | 0 |
| YousefED/typescript-json-schema | MIT | 34 | 23 | 2 | 0 | 7 | 2 | 0 | 0 |

> 说明：这张表是统一的 dry-run 结果。实际标签执行还并入了早期用 `--first-parent` 窗口跑出的若干场景（`ts-pattern`、`node-cron` 等），因此第 5 节执行了 55 个场景，略多于表中的 49 个候选。两个窗口的差异见第 9 节。

## 5. 标签结果

### 5.1 总数

| 指标 | 数量 |
|---|---:|
| 实际执行场景 | 55 |
| **should allow** | **20** |
| **should block** | **0** |
| 排除 | 35 |
| 其中 `typecheck` 可见的 block | 0 |
| 其中仅运行时的 block | 0 |

排除原因：`invalid-baseline` 25、`invalid-side` 4、`no-test-script` 5、`test-command-changed` 1。

### 5.2 逐仓库

| Repository | 执行 | should block | should allow | 排除 | 排除原因 |
|---|---:|---:|---:|---:|---|
| immerjs/immer | 5 | 0 | 4 | 1 | invalid-baseline 1 |
| supermacro/neverthrow | 3 | 0 | 2 | 1 | invalid-side 1 |
| gvergnaud/ts-pattern | 2 | 0 | 2 | 0 | — |
| node-cron/node-cron | 1 | 0 | 1 | 0 | — |
| typestack/routing-controllers | 7 | 0 | 2 | 5 | invalid-baseline 5 |
| casbin/node-casbin | 6 | 0 | 1 | 5 | invalid-baseline 3, invalid-side 2 |
| typestack/class-validator | 1 | 0 | 0 | 1 | invalid-baseline 1 |
| gcanti/fp-ts | 1 | 0 | 0 | 1 | invalid-baseline 1 |
| firebase/firebase-admin-node | 5 | 0 | 0 | 5 | no-test-script 5 |
| ReactiveX/rxjs | 1 | 0 | 0 | 1 | invalid-baseline 1 |
| react-hook-form/react-hook-form | 4 | 0 | 4 | 0 | — |
| colinhacks/zod | 19 | 0 | 4 | 15 | invalid-baseline 13, invalid-side 1, test-command-changed 1 |

其余仓库（`ajv`、`awilix`、`class-transformer`、`date-fns`、`express-validator`、`io-ts`、`node-saml`、`superstruct`、`type-graphql`、`typedi`、`openid-client`、`globby`、`jest-dom`、`h3`、`ofetch`、`ts-proto`、`ts-json-schema-generator`、`typescript-json-schema`、`tsyringe`、`yup`）没有进入标签执行，原因包括：没有通过范围筛选、依赖安装失败、测试需要构建产物或外部服务、测试脚本在 `B` 上不存在。

### 5.3 should block 逐样本描述

**没有 should block 样本，因此没有逐样本描述。** 在 55 个场景中，自动合并树 `A` 的 `tsc` 和测试全部通过；没有出现“`A` 失败而 `B/P1/P2` 通过”的组合。这不是筛选时把失败样本丢掉了：所有执行过的场景都保留了 `A` 的 3 次 `tsc`/测试原始日志，可以在 `.test-workspaces/s1-mining/logs/` 中核对。

一个具体例子：`immerjs-immer-497d1a0a`（2020-05-05）中，P1 修改 `src/plugins/patches.ts` 的补丁生成逻辑，P2 修改 `src/core/finalize.ts` 与 `src/utils/common.ts` 的冻结逻辑；两侧都改到 `finalize`/`freeze` 相关路径，文本合并干净，自动合并后 2,308 个测试全部通过。这类场景在本试点中占绝大多数：改动相关，但测试覆盖不到冲突，或者两侧的改动实际上可组合。

### 5.4 should allow 样本清单

| ID | Repo | Merge date | P1 symbols | P2 symbols |
|---|---|---|---|---|
| immerjs-immer-bf90358c | immerjs/immer | 2020-08-25 | Draft, WritableDraft | shallowCopy |
| immerjs-immer-497d1a0a | immerjs/immer | 2020-05-05 | clonePatchValueIfNeeded, enablePatches, generateArrayPatches, op, value | each, finalize, freeze |
| immerjs-immer-e300fa49 | immerjs/immer | 2020-05-05 | each, finalize, freeze | descProto, markChangedProxy |
| immerjs-immer-c69eeca2 | immerjs/immer | 2020-02-04 | deepClonePatchValue, finalizeProperty, processResult | i, markChangesRecursively, min |
| supermacro-neverthrow-55cd905d | supermacro/neverthrow | 2024-09-07 | Expectation, initial, orElse, result | Expectation, myFunc, safeTry |
| supermacro-neverthrow-1f87908f | supermacro/neverthrow | 2024-08-11 | ErrExpectation, Expectation, OKExpectation, errResult, match, okResult | Expectation, FirstYieldMyError, ReturnMyError, SecondYieldMyError, YieldMyError, name, result, safeTry, unwrapped |
| casbin-node-casbin-970bfcc5 | casbin/node-casbin | 2020-08-12 | addPoliciesInternal, batchAdapter, e, removePoliciesInternal | effects, removeFilteredPolicy |
| node-cron-node-cron-d846506e | node-cron/node-cron | 2026-06-16 | TaskOptions, cleanupListeners, execute, executeTimeout, execution, result, suppressMissedWarning, task, timeoutId | - |
| react-hook-form-react-hook-form-3175b535 | react-hook-form/react-hook-form | 2019-10-18 | ElementLike, NameProp, name, register, useForm | OnSubmit, handleSubmit |
| react-hook-form-react-hook-form-6f37d238 | react-hook-form/react-hook-form | 2019-10-18 | ElementLike, NameProp, name, register, useForm | setValue |
| react-hook-form-react-hook-form-a617548a | react-hook-form/react-hook-form | 2019-10-17 | ElementLike, NameProp, name, register, useForm | reset |
| react-hook-form-react-hook-form-fd125657 | react-hook-form/react-hook-form | 2019-08-15 | FormContextValues, FormProps, ValidationReturn | FieldErrors, OnSubmit, errors, handleSubmit |
| typestack-routing-controllers-39ef1608 | typestack/routing-controllers | 2023-01-13 | forbidUnknownValues, options | forbidUnknownValues, options |
| typestack-routing-controllers-2ab4f34c | typestack/routing-controllers | 2017-09-23 | AuthController, ContentTypeController, auth3, authorizationChecker, error, jsonError, sleep, test, textError | UserActionParamsController, getUsersDirect, getUsersDirectKoa, handleSuccess, registerAction |
| gvergnaud-ts-pattern-e7fd119a | gvergnaud/ts-pattern | 2024-09-23 | ArrayToVariadicUnion, BuildOne, FindUnions, SetDeep, Update | Input, array, input, output |
| gvergnaud-ts-pattern-36b85ea8 | gvergnaud/ts-pattern | 2024-03-31 | example2 | Input, NonNullablePattern, isNonNullable, nonNullable, res, res2, t |
| colinhacks-zod-b898ee57 | colinhacks/zod | 2023-01-03 | ZodFormattedError | test |
| colinhacks-zod-d1982eaf | colinhacks/zod | 2022-12-31 | data, issue, literalFortyTwo, literalTerrificSymbol, literalTrue, literalTuna, received, result, terrificSymbol | nullish |
| colinhacks-zod-157f8c56 | colinhacks/zod | 2022-04-04 | typeCache | _parse, dataKeys, extraKeys, key |
| colinhacks-zod-5c0d9598 | colinhacks/zod | 2021-12-30 | customMap, errorMap, message, processCreateParams | a, mergeValues, result, schema, valid |

## 6. 成本

- 从克隆、安装、dry-run 到 55 个场景执行完毕，约 **2 小时 wall-clock**（3–4 路并行；机器 8 核）。
- 单个场景平均约 **2–4 分钟**：安装 20–90 秒，12 次测试 + 12 次 `tsc` 约 1–3 分钟。测试慢的仓库（`node-cron` 约 45 秒/次、`routing-controllers` 约 28 秒/次）明显更贵。
- 模型调用：**0 次**（第一阶段明确不调用模型）。没有使用 Jev、MiniMax 或任何 API key。
- 磁盘：`.test-workspaces/s1-mining/` 中保留克隆、scratch worktree 与日志；该目录已被 `.gitignore` 忽略。

## 7. 扩展到 20 个 should block 的估计

观测到 **0/55**。按 rule of three，95% 置信上界约为 `3/55 ≈ 5.5%`。据此：

| 假设 block 率 | 需要场景数 | 需要仓库数（按 1.6 场景/仓库） | 预计时间（2–4 分钟/场景，4 路并行） |
|---|---:|---:|---:|
| 5.5%（乐观上界） | ~364 | ~230 | 12–24 小时 |
| 2% | ~1,000 | ~630 | 1.5–3 天 |
| 1% | ~2,000 | ~1,250 | 3–6 天 |

这还没有计入每个新仓库的筛选、克隆、安装和测试命令适配成本（每个仓库约 5–15 分钟）。如果真实 block 率为 0（即测试根本覆盖不到这些语义冲突），增加仓库数量不会解决问题。

## 8. 主要障碍

1. **单边合并占多数。** 3,146 个合并中 1,748 个（55.6%）的合并基等于其中一个父提交。现代仓库大量使用 rebase/squash，或者 feature branch 在合并前已同步主干，导致“双方都有独立改动”的场景本来就少。
2. **范围筛选通过率低。** 只有 49/3,146（1.6%）通过“双方都有 `.ts` 改动 + ≤300 行 + ≤10 符号 + 文本无冲突”。大量合并是依赖升级、文档、CI、快照或测试文件改动。
3. **环境漂移严重。** 25/55 个执行场景在 `B` 上就无法通过 `tsc` 或测试：旧 lockfile 指向已过期镜像、旧 TypeScript 与新版 `@types` 不兼容、Node 22 与旧 Jest/Mocha 不兼容、测试需要先构建 `lib/` 或 `dist/`。我们通过逐场景安装、`--before`、改写 taobao 镜像、按 build 配置选 `tsconfig` 缓解，但仍有很多仓库不可用。
4. **测试命令不稳定。** 5 个场景在 `B` 上没有测试脚本（例如 2016–2017 年的 `firebase-admin`），1 个场景的测试脚本在四个版本之间发生变化，只能排除。
5. **测试覆盖不到语义冲突。** 这是 0 个 block 的最可能原因。真实合并中两侧改动相关、文本合并干净、测试全绿，但语义上仍可能不一致；RQ1 的执行标签只能发现被现有测试捕获的冲突。要得到 should block，需要仓库的测试恰好覆盖冲突路径，或者冲突导致类型检查失败。
6. **构建依赖。** `awilix`、`node-saml` 等仓库的测试需要先构建产物；按约束只运行 `tsc` 和声明的测试命令，不能运行 `npm run build`，因此这些场景只能排除。
7. **仓库规模。** `zod`、`rxjs`、`firebase-admin`、`fp-ts`、`date-fns`、`ts-proto` 超过 2 万行；它们只用于探索，不应进入正式数据集。
8. **枚举窗口不一致。** 试点中途从 `--first-parent` 改为遍历全部合并提交，以增加候选；第 4 节的 dry-run 与第 5 节的执行集合因此不是完全同一窗口。第二阶段必须先冻结一个枚举规则。

## 9. 备选方案

按提示词要求，不自行改变方案；以下选项供作者选择。

### 方案 A：放宽到 JavaScript / TSX / 多包仓库

- 预计候选场景可增加 3–5 倍（JS 测试文件、`.tsx` 组件、monorepo 包内改动都会进入）。
- 但测试覆盖问题不变，should block 仍然取决于测试是否捕获冲突；环境适配成本更高。
- 需要重新定义“双方修改都在 `.ts`”的筛选口径。

### 方案 B：以类型检查可见的 build conflict 为主要样本

- 只保留 `A` 的 `tsc` 失败、`B/P1/P2` 通过的场景，即 `typecheck` 可见的冲突。
- 本次试点中这类样本为 0；需要专门挑选编译期强约束的项目（大量接口/泛型/导出签名），并把 `tsc -b` 或项目的 build typecheck 作为 oracle。
- 优点：标签稳定、不依赖测试覆盖；缺点：样本更少，且与 RQ1 的“运行时测试”口径不同。

### 方案 C：用“合并后修复”作为正样本代理

- 对每个文本无冲突的合并 `M`，在后续 7–14 天的提交中找 touch 同一文件/符号的修复提交；把“合并后很快被修复”作为语义冲突候选，再人工/测试确认。
- 这是文献中常见的语义冲突挖掘启发式，可以在不依赖测试失败的情况下找到正样本。
- 需要额外定义“修复提交”的判定规则，并人工审查，成本高于纯执行标签。

### 方案 D：真实快照 + 注入冲突的混合数据集

- 项目快照、文件内容、测试都来自真实仓库；冲突由已知的真实 bug-fix diff 注入到另一侧，形成“真实代码 + 受控冲突”。
- 不是纯合并历史，但可以保证 should block 的数量和类型分布；论文中必须明确标注为 hybrid，不能声称是纯真实合并。
- 与第二阶段的回放轨迹格式兼容，转换成本最低。

### 方案 E：使用已有的语义冲突基准

- 如果领域内有公开的、许可证允许的语义冲突数据集（例如论文 artifact），可以直接复用或做交叉验证；本次试点未使用，因为要求从开源项目合并历史挖掘。

**建议**：不要用当前 0 block 的结果直接进入第二阶段。若作者希望保留“纯真实合并历史”的卖点，优先尝试方案 C（合并后修复代理）并扩大仓库到 100+；若更看重 should block 的数量与可控性，选择方案 D，并在论文中明确 hybrid 定位。方案 B 可以作为补充的 typecheck 可见子集。

## 10. 不确定性与偏差

1. **合并枚举窗口。** 试点早期使用 `--first-parent`，后期改为全部合并提交；第 5 节的 55 个场景是两个窗口的并集，不是单一冻结规则的产物。第二阶段必须固定一个规则并重跑。
2. **`tsc` 口径。** 使用 `tsc --noEmit --skipLibCheck -p <config>`，config 由 `B` 上探测选择。严格说不是裸 `tsc --noEmit`；原因是真实仓库的默认 tsconfig 常比 build 配置更严格，且第三方 `@types` 会污染基线。`skipLibCheck` 只跳过 `.d.ts` 检查，不跳过项目代码。
3. **依赖安装。** 无 lockfile 的仓库用 `npm install --before <B 日期>` 近似历史依赖；有 lockfile 的仓库用 `npm ci`/`yarn --frozen-lockfile`。前者不是精确复现，可能引入当时之后发布但满足范围的版本。
4. **测试命令。** 优先选仓库声明的单元测试脚本，但 `immer` 使用 `jest` override（跳过 build/flow）。这改变了“仓库声明的完整 test 脚本”，但没有改变测试用例本身。
5. **符号计数。** 用 AST 最小命名声明做启发式；接口属性、重载、箭头函数赋值可能被计为多个符号，导致部分场景被 10 符号上限排除。
6. **非 `.ts` 改动。** 只记录、不建模；`package.json`、lockfile、测试配置的变化可能影响真实执行，但回放轨迹不会包含它们。第二阶段需要在清单中逐场景记录被忽略的文件。
7. **测试稳定性。** 每个版本 3 次，但没有随机化测试顺序、没有隔离网络/时间/随机种子；三次一致不等于绝对稳定。
8. **0 block 的解释。** 不能断言“这些合并没有语义冲突”；只能说“现有测试和类型检查没有捕获到”。这是执行标签的固有限制，不是挖掘流程的错误。
9. **仓库规模。** 6 个仓库超过 2 万行，违反原始筛选条件，只用于探索；正式数据集应排除或单独报告。
10. **许可证。** 只检查了仓库根 LICENSE 与 `package.json` 的 license 字段；没有逐文件核对 SPDX 头。第二阶段提交最小片段前需要再做一次许可证审计。

## 11. 复现

在仓库根目录：

```sh
# 1. 克隆（代理仅用于本机网络；不要提交）
git -c http.proxy=http://127.0.0.1:7897 clone --single-branch \
  https://github.com/<owner>/<repo>.git \
  .test-workspaces/s1-mining/repos/<dir>

# 2. 只做范围筛选，不执行
node --experimental-strip-types scripts/s1-real/mine.ts \
  --repo <owner>/<repo> --scan 400 --dry-run

# 3. 执行标签（每个场景在 B 上安装依赖，四版本各 3 次）
node --experimental-strip-types scripts/s1-real/mine.ts \
  --repo <owner>/<repo> --scan 400 --max-allow 20 --max-block 10

# 4. 汇总
node --experimental-strip-types scripts/s1-real/summarize.ts
```

结果写入 `.test-workspaces/s1-mining/results/*.jsonl` 与 `summary.json`；日志在 `.test-workspaces/s1-mining/logs/`。这些目录均被 `.gitignore` 忽略，不进入提交。

## 12. 产物与提交

本阶段只新增：

- `docs/conflict-guard/experiment/s1-real/PILOT.md`（本文件）
- `scripts/s1-real/mine.ts`
- `scripts/s1-real/summarize.ts`
- `scripts/s1-real/repos.json`
- `scripts/s1-real/README.md`

没有修改 `packages/conflict-guard/src`，没有修改 d1-v4 数据集或回放工具，没有调用模型，没有 push。

提交信息（Conventional Commits）：`feat(s1-real): add real-merge mining pilot`。

**到此停止，等待作者确认后再进入第二阶段。**
