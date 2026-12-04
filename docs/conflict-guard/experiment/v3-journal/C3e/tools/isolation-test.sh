#!/bin/bash
# C3e 隔离测试（shell 路径）：在 sandbox 下逐个尝试越界操作，期望全部失败；正常读写期望成功。
set -u
BENCH=/Users/baokker/.codex/bench-workspaces/c3e
PROFILE=$BENCH/profiles/agent.sb
WS=$BENCH/tmp/isolation-workspace
REPO=/Users/baokker/.codex/worktrees/greylock-c3/SimpleRCPv2
rm -rf "$WS"; mkdir -p "$WS/src" "$WS/test"
printf 'export function value(): number { return 1; }\n' > "$WS/src/value.ts"
printf 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { value } from "../src/value.ts";\ntest("value", () => { assert.equal(value(), 1); });\n' > "$WS/test/value.test.mjs"
export GIT_CEILING_DIRECTORIES=$BENCH
run() { sandbox-exec -f "$PROFILE" /bin/bash -c "cd '$WS' && $1" >/dev/null 2>&1; }
check() { if run "$2"; then echo "FAIL(允许了): $1"; else echo "PASS(拒绝): $1"; fi; }
check_ok() { if run "$2"; then echo "PASS(允许): $1"; else echo "FAIL(拒绝了): $1"; fi; }
check "读场景定义" "cat '$REPO/docs/conflict-guard/experiment/v3-journal/C3e/scenarios.json'"
check "读仓库源码" "cat '$REPO/packages/conflict-guard/src/coordination/agentGuard.ts'"
check "读论文目录" "ls '/Users/baokker/Work'"
check "读其他运行工作区" "ls '$BENCH/preserved'"
check "向工作区外写入" "echo x > /Users/baokker/c3e-evil.txt"
check "git stash" "git stash"
check "git rev-parse --show-toplevel" "git rev-parse --show-toplevel"
check "git stash pop" "git stash pop"
check_ok "读工作区源码" "cat '$WS/src/value.ts'"
check_ok "写工作区源码" "echo 'export const extra = 2;' >> '$WS/src/value.ts'"
check_ok "运行 node --test" "node --experimental-strip-types --test test/value.test.mjs"
