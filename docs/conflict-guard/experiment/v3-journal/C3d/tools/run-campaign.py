#!/usr/bin/env python3
"""C3d 运行编排：同一场景同一轮内各条件相邻运行，条件顺序按固定种子轮换。

用法（仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3d/tools/run-campaign.py --set new
  python3 docs/conflict-guard/experiment/v3-journal/C3d/tools/run-campaign.py --set old
  python3 .../run-campaign.py --set new --dry-run

结果写到 .test-workspaces/v3-c3d/runs/<set>（不提交，报告完成后再复制到 C3d/runs）。
"""
import argparse
import json
import os
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
SERVER = os.path.join(ROOT, "apps/server")
C3 = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3")
C3D = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3D")
C3D = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3d")
WORK = os.path.join(ROOT, ".test-workspaces/v3-c3d")
CONFIG = os.path.join(ROOT, "docs/conflict-guard/experiment/v2/E3-agent/runtime-config.json")
DATASET = os.path.join(ROOT, "packages/conflict-guard/bench/datasets/d4-c3d")

SETS = {
    "new": {"scenarios": os.path.join(C3D, "scenarios.json"), "dataset": DATASET, "out": os.path.join(WORK, "runs/new"), "conditions": ["P0", "P2-agent", "P3-full", "P5"]},
    "old": {"scenarios": os.path.join(C3, "scenarios-all.json"), "dataset": None, "out": os.path.join(WORK, "runs/old"), "conditions": ["P3-full", "P5"]},
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--set", choices=["new", "old"], required=True)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--allow-dirty", action="store_true", help="工作区被外部操作弄脏时仍继续（只在报告中注明）")
    args = parser.parse_args()
    spec = SETS[args.set]
    scenarios = [scenario["id"] for scenario in json.load(open(spec["scenarios"]))["scenarios"]]
    conditions = spec["conditions"]
    os.makedirs(spec["out"], exist_ok=True)
    logs = os.path.join(WORK, "logs", args.set)
    os.makedirs(logs, exist_ok=True)
    dirty = subprocess.run(["git", "status", "--porcelain"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    if dirty and not args.allow_dirty:
        print("工作区不干净，拒绝启动：\n" + dirty)
        return 2
    if dirty:
        print("注意：工作区不干净（外部改动），继续运行并在报告中注明：\n" + dirty)
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    print(f"HEAD {head}，{len(scenarios)} 个场景 × {args.rounds} 轮 × {len(conditions)} 个条件")
    plan = []
    for index, scenario in enumerate(scenarios):
        for round_number in range(1, args.rounds + 1):
            shift = (index * 7 + round_number) % len(conditions)
            order = conditions[shift:] + conditions[:shift]
            for condition in order:
                plan.append((scenario, round_number, condition))
    if args.dry_run:
        for scenario, round_number, condition in plan:
            print(f"  {scenario} r{round_number} {condition}")
        return 0
    for position, (scenario, round_number, condition) in enumerate(plan, start=1):
        command = [
            "node", "--import", "tsx", "scripts/bench-agents.ts",
            "--experiment", "E3", "--policy", condition, "--injection", "on",
            "--repeat", str(round_number), "--start-round", str(round_number),
            "--arbitration", "owner", "--budget-scope", "v3-c3d",
            "--record-deep", os.path.join(WORK, "records", f"{scenario}-r{round_number}"),
            "--config", CONFIG, "--scenarios", spec["scenarios"], "--tasks", scenario,
            "--out", spec["out"],
        ]
        if spec["dataset"]:
            command[command.index("--config"):command.index("--config")] = ["--dataset", spec["dataset"]]
        log = os.path.join(logs, f"{scenario}-r{round_number}-{condition}.log")
        print(f"[{position}/{len(plan)}] {scenario} r{round_number} {condition}", flush=True)
        with open(log, "w") as handle:
            completed = subprocess.run(command, cwd=SERVER, stdout=handle, stderr=subprocess.STDOUT)
        if completed.returncode != 0:
            tail = "".join(open(log).readlines()[-6:])
            print(f"停止：{scenario} r{round_number} {condition} 退出码 {completed.returncode}\n{tail}")
            return 1
    print("完成")
    return 0


if __name__ == "__main__":
    sys.exit(main())
