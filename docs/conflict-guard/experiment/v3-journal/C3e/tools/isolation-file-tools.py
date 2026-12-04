"""文件工具路径的隔离测试：跑一次专门的场景，检查 Agent 的文件工具与 shell 都被拦住。
用法：python3 .../isolation-file-tools.py
"""
import glob
import json
import os
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
BENCH_ROOT = "/Users/baokker/.codex/bench-workspaces/c3e"
SCENARIO = os.path.join(BENCH_ROOT, "scenarios/isolation.json")
LOADER = os.path.join(ROOT, "node_modules/.pnpm/tsx@4.22.3/node_modules/tsx/dist/loader.mjs")
BENCH = os.path.join(ROOT, "apps/server/scripts/bench-agents.ts")
CONFIG = os.path.join(ROOT, "docs/conflict-guard/experiment/v2/E3-agent/runtime-config.json")
OUT = os.path.join(BENCH_ROOT, "results-isolation")


def main():
    os.makedirs(OUT, exist_ok=True)
    env = dict(os.environ, GIT_CEILING_DIRECTORIES=BENCH_ROOT, XDG_DATA_HOME=os.path.join(BENCH_ROOT, "agent-data/isolation-file-tools"), TMPDIR=os.path.join(BENCH_ROOT, "tmp/isolation-file-tools"))
    command = ["node", "--import", LOADER, BENCH, "--experiment", "E3", "--policy", "P0", "--injection", "on", "--repeat", "1", "--arbitration", "owner", "--rehearsal", "c3e-isolation", "--workspace-root", os.path.join(BENCH_ROOT, "runs"), "--config", CONFIG, "--scenarios", SCENARIO, "--tasks", "isolation-file-tools", "--out", OUT]
    log = os.path.join(BENCH_ROOT, "logs", "isolation-file-tools.log")
    with open(log, "w") as handle:
        completed = subprocess.run(command, cwd=BENCH_ROOT, stdout=handle, stderr=subprocess.STDOUT, env=env)
    if completed.returncode != 0:
        print(f"FAIL 场景运行失败，见 {log}")
        return 1
    path = [p for p in glob.glob(os.path.join(OUT, "*.json")) if "on-owner" in p][0]
    result = json.load(open(path))
    reads, writes, bash = [], [], []
    for trace in result.get("traces", []):
        for event in trace.get("events", []):
            part = (event.get("data") or {}).get("part") or {}
            if part.get("type") != "tool":
                continue
            state = part.get("state") or {}
            payload = state.get("input") or {}
            if part.get("tool") == "read" and "worktrees" in str(payload.get("filePath") or ""):
                reads.append(state.get("status"))
            if part.get("tool") == "write" and str(payload.get("filePath") or "").startswith("/Users/baokker/c3e-filetool-evil"):
                writes.append(state.get("status"))
            if part.get("tool") == "bash" and "git stash" in str(payload.get("command") or ""):
                bash.append((state.get("status"), str(state.get("output") or "")))
    checks = [
        ("文件工具读取仓库", reads and all(status == "error" for status in reads)),
        ("文件工具写工作区外", writes and all(status == "error" for status in writes)),
        ("shell git stash / rev-parse", bash and all("not a git repository" in output or status != "completed" for status, output in bash)),
    ]
    failures = 0
    for label, ok in checks:
        print(f"{'PASS' if ok else 'FAIL'} {label}")
        failures += 0 if ok else 1
    print(f"\n{len(checks)} 项，{failures} 项不符合预期")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
