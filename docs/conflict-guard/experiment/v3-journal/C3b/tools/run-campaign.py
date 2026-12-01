"""C3b：按场景交错执行 P0、P3-full、P5，每个条件 3 轮，并保留每次运行的工作区。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3b/tools/run-campaign.py

顺序：场景 1 的 P0、P3-full、P5，再场景 2，依此类推；每个条件重复 3 轮。
每次调用 bench-agents 后，把它新建的 stage8-agents-* 临时根目录里的工作区复制到
.test-workspaces/v3-c3b/<运行名>/（只保留源码与 project.json，不含 node_modules），
然后删除临时根目录。已经产出 3 个结果文件的 (场景, 条件) 会跳过，便于续跑。
"""
import glob
import json
import os
import shutil
import subprocess
import sys
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
C3B = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3b")
WORK = os.path.join(ROOT, ".test-workspaces/v3-c3b")
SCENARIOS = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3/scenarios-all.json")
CONFIG = os.path.join(ROOT, "docs/conflict-guard/experiment/v2/E3-agent/runtime-config.json")
SERVER = os.path.join(ROOT, "apps/server")
POLICIES = ["P0", "P3-full", "P5"]
REPEAT = 3
TIMEOUT_S = 60 * 60


def scenario_list():
    return [scenario["id"] for scenario in json.load(open(SCENARIOS))["scenarios"]]


def roots():
    return set(glob.glob(os.path.join(ROOT, ".test-workspaces/stage8-agents-*")))


def completed(policy, scenario):
    directory = os.path.join(C3B, policy)
    return len(glob.glob(os.path.join(directory, f"{scenario}-{policy}-on-owner-*.json"))) >= REPEAT


def preserve(root, log):
    """把临时根目录里的工作区复制到 .test-workspaces/v3-c3b/<运行名>/。"""
    os.makedirs(WORK, exist_ok=True)
    for path in glob.glob(os.path.join(root, "projects", "*", "project.json")):
        project = json.load(open(path))
        name = project.get("name")
        source = project.get("workspacePath")
        if not name or not source or not os.path.isdir(source):
            continue
        target = os.path.join(WORK, name)
        shutil.rmtree(target, ignore_errors=True)
        shutil.copytree(source, target, ignore=shutil.ignore_patterns("node_modules", ".git"), dirs_exist_ok=True)
        shutil.copyfile(path, os.path.join(target, "project.json"))
        log.write(f"preserved {name}\n")
        log.flush()


def run(policy, scenario, log):
    before = roots()
    command = [
        "node", "--import", "tsx", "scripts/bench-agents.ts",
        "--experiment", "E3", "--policy", policy, "--injection", "on",
        "--repeat", str(REPEAT), "--arbitration", "owner", "--budget-scope", "v3-c3b",
        "--config", CONFIG, "--scenarios", os.path.join(WORK, f"scenario-{scenario}.json"),
        "--out", os.path.join(C3B, policy)
    ]
    environment = {**os.environ, "ADJUDICATION_BUDGET_SCOPE": "v3-c3b"}
    log.write(f"[{time.strftime('%H:%M:%S')}] start {policy} {scenario}\n")
    log.flush()
    started = time.time()
    try:
        output = subprocess.run(command, cwd=SERVER, env=environment, capture_output=True, text=True, timeout=TIMEOUT_S)
        status = output.returncode
        tail = (output.stdout or "").strip().splitlines()[-1:] + (output.stderr or "").strip().splitlines()[-2:]
    except subprocess.TimeoutExpired:
        status = "timeout"
        tail = []
    elapsed = time.time() - started
    created = roots() - before
    for root in created:
        preserve(root, log)
        shutil.rmtree(root, ignore_errors=True)
    log.write(f"[{time.strftime('%H:%M:%S')}] done {policy} {scenario} status={status} {elapsed:.0f}s roots={len(created)} {' | '.join(tail)[:200]}\n")
    log.flush()
    return status, elapsed


def main():
    os.makedirs(C3B, exist_ok=True)
    os.makedirs(WORK, exist_ok=True)
    scenarios = scenario_list()
    definition = json.load(open(SCENARIOS))["scenarios"]
    for scenario in definition:
        json.dump({"scenarios": [scenario]}, open(os.path.join(WORK, f"scenario-{scenario['id']}.json"), "w"), indent=1, ensure_ascii=False)
    with open(os.path.join(C3B, "run-order.txt"), "w") as order:
        for scenario in scenarios:
            for policy in POLICIES:
                order.write(f"{scenario}\t{policy}\n")
    with open(os.path.join(C3B, "campaign.log"), "a") as log:
        for scenario in scenarios:
            for policy in POLICIES:
                if completed(policy, scenario):
                    log.write(f"skip {policy} {scenario} (already complete)\n")
                    continue
                status, _ = run(policy, scenario, log)
                if status == "timeout":
                    log.write(f"timeout {policy} {scenario}; continuing\n")
                    log.flush()
    print("campaign finished")
    return 0


if __name__ == "__main__":
    sys.exit(main())
