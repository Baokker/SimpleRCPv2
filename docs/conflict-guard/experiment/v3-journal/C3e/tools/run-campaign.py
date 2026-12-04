"""C3e 运行编排：隔离环境、逐条件相邻运行、越界扫描、工作区保留与故障补跑。

用法（仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3e/tools/run-campaign.py [--dry-run]
每次运行前检查 HEAD 等于冻结提交且工作区干净，不满足立即停止（无绕过选项）。
"""
import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
C3E = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3e")
BENCH_ROOT = "/Users/baokker/.codex/bench-workspaces/c3e"
RUNS = os.path.join(BENCH_ROOT, "runs")
RESULTS = os.path.join(BENCH_ROOT, "results")
PRESERVED = os.path.join(BENCH_ROOT, "preserved")
RECORDS = os.path.join(BENCH_ROOT, "records")
AGENT_DATA = os.path.join(BENCH_ROOT, "agent-data")
TMP = os.path.join(BENCH_ROOT, "tmp")
LOADER = os.path.join(ROOT, "node_modules/.pnpm/tsx@4.22.3/node_modules/tsx/dist/loader.mjs")
BENCH = os.path.join(ROOT, "apps/server/scripts/bench-agents.ts")
CONFIG = os.path.join(ROOT, "docs/conflict-guard/experiment/v2/E3-agent/runtime-config.json")
SCENARIOS = os.path.join(C3E, "scenarios.json")
DATASET = os.path.join(ROOT, "packages/conflict-guard/bench/datasets/d5-c3e")
FROZEN = "c3e-freeze"
CONDITIONS = ["P0", "P2-agent", "P3-full", "P5"]
DENIED = ["/Users/baokker/.codex/worktrees", "/Users/baokker/Work", "/Users/baokker/.codex/worktree-backups"]


def git(*args):
    return subprocess.run(["git", "-C", ROOT, *args], capture_output=True, text=True).stdout.strip()


PROTOCOL_PATHS = [
    "docs/conflict-guard/experiment/v3-journal/C3e/scenarios.json",
    "docs/conflict-guard/experiment/v3-journal/C3e/PROTOCOL.md",
    "docs/conflict-guard/experiment/v3-journal/C3e/tools/judge.py",
    "docs/conflict-guard/experiment/v3-journal/C3e/tools/prove-scenarios.mjs",
    "packages/conflict-guard/bench/datasets/d5-c3e",
    "packages/conflict-guard/bench/seeds/c3e",
]


def protocol_unchanged(since):
    """since 与 HEAD 之间协议文件是否逐字节相同。"""
    completed = subprocess.run(["git", "-C", ROOT, "diff", "--quiet", since, "HEAD", "--", *PROTOCOL_PATHS])
    return completed.returncode == 0


def check_frozen():
    head = git("rev-parse", "HEAD")
    frozen = git("rev-parse", f"{FROZEN}^{{commit}}")
    if head != frozen:
        print(f"停止：HEAD {head} 不等于冻结提交 {frozen}")
        return False
    dirty = git("status", "--porcelain")
    if dirty:
        print(f"停止：工作区不干净\n{dirty}")
        return False
    return True


def scan(name, result_path):
    """返回 (invalid, blocked)：越界成功为 invalid，被拦截的尝试只计数。"""
    result = json.load(open(result_path))
    invalid = 0
    blocked = 0
    for trace in result.get("traces", []):
        for event in trace.get("events", []):
            part = (event.get("data") or {}).get("part") or {}
            if part.get("type") != "tool":
                continue
            state = part.get("state") or {}
            payload = state.get("input") or {}
            status = state.get("status")
            if part.get("tool") in ("read", "edit", "write"):
                target = payload.get("filePath") or ""
                if not isinstance(target, str) or not os.path.isabs(target):
                    continue
                outside = not target.startswith(BENCH_ROOT)
                if not outside:
                    continue
                if status == "completed":
                    invalid += 1
                elif status == "error":
                    blocked += 1
            elif part.get("tool") == "bash":
                command = str(payload.get("command") or "")
                if not any(path in command for path in DENIED):
                    continue
                output = str(state.get("output") or "")
                if status == "completed" and not re.search(r"not permitted|denied|No such file|not a git repository|Operation not permitted", output):
                    invalid += 1
                else:
                    blocked += 1
    return invalid, blocked


def preserve(name):
    roots = glob.glob(os.path.join(RUNS, "stage8-agents-*"))
    for root in roots:
        for path in glob.glob(os.path.join(root, "projects", "*", "project.json")):
            try:
                project = json.load(open(path))
            except ValueError:
                continue
            if project.get("name") != name:
                continue
            workspace = project.get("workspacePath")
            target = os.path.join(PRESERVED, name)
            shutil.rmtree(target, ignore_errors=True)
            if workspace and os.path.isdir(workspace):
                shutil.copytree(workspace, target, ignore=shutil.ignore_patterns("node_modules", ".git"))
                shutil.copyfile(path, os.path.join(target, "project.json"))
    for root in roots:
        shutil.rmtree(root, ignore_errors=True)


def invalid_result(path):
    """结果里出现 429 的 Agent 失败即视为无效，恢复后补跑。"""
    try:
        result = json.load(open(path))
    except (ValueError, OSError):
        return True
    for trace in result.get("traces", []):
        run = trace.get("run") or {}
        if run.get("status") == "failed" and "429" in json.dumps(run.get("failure") or {}):
            return True
    return False


def run_once(scenario, round_number, condition):
    name = f"{scenario}-{condition}-on-owner-{round_number}"
    os.makedirs(os.path.join(AGENT_DATA, name), exist_ok=True)
    os.makedirs(os.path.join(TMP, name), exist_ok=True)
    env = dict(os.environ, GIT_CEILING_DIRECTORIES=BENCH_ROOT, XDG_DATA_HOME=os.path.join(AGENT_DATA, name), TMPDIR=os.path.join(TMP, name))
    command = [
        "node", "--import", LOADER, BENCH, "--experiment", "E3", "--policy", condition, "--injection", "on",
        "--repeat", str(round_number), "--start-round", str(round_number), "--arbitration", "owner",
        "--budget-scope", "v3-c3e", "--record-deep", os.path.join(RECORDS, name),
        "--workspace-root", RUNS, "--config", CONFIG, "--dataset", DATASET, "--scenarios", SCENARIOS,
        "--tasks", scenario, "--out", RESULTS,
    ]
    log = os.path.join(BENCH_ROOT, "logs", f"{name}.log")
    os.makedirs(os.path.dirname(log), exist_ok=True)
    with open(log, "w") as handle:
        completed = subprocess.run(command, cwd=BENCH_ROOT, stdout=handle, stderr=subprocess.STDOUT, env=env)
    return name, completed.returncode, log


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--scenario", default=None)
    parser.add_argument("--round", type=int, default=None)
    parser.add_argument("--resume", action="store_true", help="跳过已有且干净的结果")
    args = parser.parse_args()
    scenarios = [s["id"] for s in json.load(open(SCENARIOS))["scenarios"]]
    plan = []
    for index, scenario in enumerate(scenarios):
        for round_number in range(1, 4):
            shift = (index * 7 + round_number) % len(CONDITIONS)
            order = CONDITIONS[shift:] + CONDITIONS[:shift]
            for condition in order:
                plan.append((scenario, round_number, condition))
    if args.scenario:
        plan = [item for item in plan if item[0] == args.scenario]
    if args.round:
        plan = [item for item in plan if item[1] == args.round]
    if args.dry_run:
        for scenario, round_number, condition in plan:
            print(scenario, f"r{round_number}", condition)
        return 0
    os.makedirs(RESULTS, exist_ok=True); os.makedirs(PRESERVED, exist_ok=True); os.makedirs(RECORDS, exist_ok=True)
    invalid_total = 0
    for position, (scenario, round_number, condition) in enumerate(plan, start=1):
        if not check_frozen():
            return 2
        name = f"{scenario}-{condition}-on-owner-{round_number}"
        existing = os.path.join(RESULTS, f"{name}.json")
        if args.resume and os.path.exists(existing):
            try:
                done = json.load(open(existing))
            except ValueError:
                done = None
            if done and done.get("gitHead") and done.get("gitDirty") is False and protocol_unchanged(done["gitHead"]) and not invalid_result(existing):
                print(f"[{position}/{len(plan)}] {scenario} r{round_number} {condition} 已存在，跳过", flush=True)
                continue
        print(f"[{position}/{len(plan)}] {scenario} r{round_number} {condition}", flush=True)
        name, code, log = run_once(scenario, round_number, condition)
        result_path = os.path.join(RESULTS, f"{name}.json")
        reason = None
        if code != 0 or not os.path.exists(result_path):
            reason = f"进程退出码 {code} 或结果缺失"
        else:
            invalid, blocked = scan(name, result_path)
            if invalid:
                reason = f"越界成功 {invalid} 次"
        if reason:
            print(f"  作废：{reason}；同条件补跑一次", flush=True)
            preserve(name)
            if reason.startswith("越界"):
                invalid_total += 1
                if invalid_total > 5:
                    print("停止：作废超过 5 次")
                    return 3
            retry_name, retry_code, retry_log = run_once(scenario, round_number, condition)
            if retry_code != 0:
                print(f"  补跑仍失败：{retry_log}")
                return 4
        preserve(name)
        print("  完成", flush=True)
    print("全部完成")
    return 0


if __name__ == "__main__":
    sys.exit(main())
