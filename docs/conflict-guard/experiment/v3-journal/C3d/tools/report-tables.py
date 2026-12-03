"""C3d：生成主表、按场景表、来源表、被拒写入与深判统计。

用法（仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3d/tools/report-tables.py
读取 C3d/judgements.json 与 runs/ 下的轨迹，输出 Markdown 到标准输出。
"""
import collections
import glob
import json
import os
import statistics

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
C3D = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3d")
WORK = os.path.join(ROOT, ".test-workspaces/v3-c3d")
ORDER = {"accepted": 0, "conflicting": 1, "safe-failure": 2, "other-failure": 3, "unknown": 4}


def load():
    return json.load(open(os.path.join(C3D, "judgements.json")))["runs"]


def main_table(runs, label, caliber):
    key = "outcome" if caliber == "strict" else "outcomeTask"
    print(f"\n## 主表（{label}，{caliber}）\n")
    print("| 条件 | accepted | conflicting | 安全失败 | 其他失败 | 无法判定 | 运行 |")
    print("|---|---:|---:|---:|---:|---:|---:|")
    for condition in ("P0", "P2-agent", "P3-full", "P5"):
        items = [run for run in runs if run["condition"] == condition]
        if not items:
            continue
        counts = collections.Counter(run[key] for run in items)
        print(f"| {condition} | {counts.get('accepted', 0)} | {counts.get('conflicting', 0)} | {counts.get('safe-failure', 0)} | {counts.get('other-failure', 0)} | {counts.get('unknown', 0)} | {len(items)} |")


def by_category(runs, label):
    print(f"\n## 按类别（{label}，严格）\n")
    categories = []
    for run in runs:
        if run["category"] not in categories:
            categories.append(run["category"])
    print("| 类别 | 条件 | accepted | conflicting | 安全失败 | 其他失败 | 运行 |")
    print("|---|---|---:|---:|---:|---:|---:|")
    for category in categories:
        for condition in ("P0", "P2-agent", "P3-full", "P5"):
            items = [run for run in runs if run["condition"] == condition and run["category"] == category]
            if not items:
                continue
            counts = collections.Counter(run["outcome"] for run in items)
            print(f"| {category} | {condition} | {counts.get('accepted', 0)} | {counts.get('conflicting', 0)} | {counts.get('safe-failure', 0)} | {counts.get('other-failure', 0)} | {len(items)} |")


def by_scenario(runs, label):
    print(f"\n## 按场景（{label}，严格：accepted/conflicting/其他）\n")
    scenarios = []
    for run in runs:
        if run["scenario"] not in scenarios:
            scenarios.append(run["scenario"])
    conditions = [condition for condition in ("P0", "P2-agent", "P3-full", "P5") if any(run["condition"] == condition for run in runs)]
    print("| 场景 | " + " | ".join(conditions) + " |")
    print("|---|" + "---|" * len(conditions))
    for scenario in scenarios:
        cells = []
        for condition in conditions:
            items = [run for run in runs if run["condition"] == condition and run["scenario"] == scenario]
            if not items:
                cells.append("—")
                continue
            counts = collections.Counter(run["outcome"] for run in items)
            cells.append(f"{counts.get('accepted', 0)}/{counts.get('conflicting', 0)}/{counts.get('safe-failure', 0) + counts.get('other-failure', 0)}")
        print(f"| {scenario} | " + " | ".join(cells) + " |")


def sources(runs, label):
    print(f"\n## 冲突来源（{label}）\n")
    print("| 条件 | conflicting | 来源 1 新写 | 来源 2 拒绝或撤回后恢复 | 来源 3 从未改过 | 无法定位 |")
    print("|---|---:|---:|---:|---:|---:|")
    for condition in ("P0", "P2-agent", "P3-full", "P5"):
        items = [run for run in runs if run["condition"] == condition and run["outcome"] == "conflicting"]
        if not items and not any(run["condition"] == condition for run in runs):
            continue
        counts = collections.Counter(run.get("source") for run in items)
        print(f"| {condition} | {len(items)} | {counts.get(1, 0)} | {counts.get(2, 0)} | {counts.get(3, 0)} | {counts.get(None, 0)} |")


def operations(runs, label):
    print(f"\n## 被拒写入、撤回块、卡片与等待（{label}）\n")
    print("| 条件 | 运行 | 被拒写入 | 撤回块 | 卡片 | 等待中位数 s | 等待范围 s | 判定事件 |")
    print("|---|---:|---:|---:|---:|---|---|---:|")
    for condition in ("P0", "P2-agent", "P3-full", "P5"):
        items = [run for run in runs if run["condition"] == condition]
        if not items:
            continue
        waits = [wait for run in items for wait in run.get("waits", [])]
        cards = sum(run.get("cards", 0) for run in items)
        calls = sum((run.get("trace") or {}).get("pair_judged", 0) for run in items)
        rejected = sum(run.get("rejected", 0) for run in items)
        blocks = sum(run.get("revertedBlocks", 0) for run in items)
        if waits:
            print(f"| {condition} | {len(items)} | {rejected} | {blocks} | {cards} | {statistics.median(waits) / 1000:.1f} | {min(waits) / 1000:.1f}–{max(waits) / 1000:.1f} | {calls} |")
        else:
            print(f"| {condition} | {len(items)} | {rejected} | {blocks} | {cards} | — | — | {calls} |")


def deep_stats(label):
    print(f"\n## 深判与重评（{label}）\n")
    calls = collections.Counter()
    fallbacks = set()
    reevaluations = []
    for path in glob.glob(os.path.join(WORK, f"runs/{label}/*.jsonl")):
        run = os.path.basename(path)[:-6]
        for line in open(path):
            try:
                event = json.loads(line)
            except ValueError:
                continue
            kind = event.get("type")
            if kind == "provider_call" and event.get("role") == "deep":
                calls[(event.get("point"), event.get("status"))] += 1
            elif kind == "agent_analysis_fallback":
                fallbacks.add((run, event.get("pairId")))
            elif kind == "agent_analysis_reevaluation":
                reevaluations.append(event)
    print("| 检查点 | 成功 | 截断 | 取消 | 其他 |")
    print("|---|---:|---:|---:|---:|")
    for point in ("T2", "T3"):
        success = calls.get((point, "success"), 0)
        truncated = calls.get((point, "invalid-format"), 0)
        cancelled = calls.get((point, "cancelled"), 0)
        other = sum(count for (p, status), count in calls.items() if p == point and status not in ("success", "invalid-format", "cancelled"))
        print(f"| {point} | {success} | {truncated} | {cancelled} | {other} |")
    print(f"\n- 退回本地裁决（按运行与修改对去重）：{len(fallbacks)} 次")
    if reevaluations:
        changed = [event for event in reevaluations if event.get("changed")]
        unstable = [event for event in reevaluations if not event.get("stable")]
        print(f"- 预算到期后的本地重评：{len(reevaluations)} 次，尝试次数合计 {sum(event.get('attempts', 0) for event in reevaluations)}，改变结论 {len(changed)} 次，不稳定 {len(unstable)} 次")
        for event in changed[:12]:
            print(f"  - {event.get('previousDecision')} → {event.get('decision')}（{event.get('attempts')} 次尝试）")
    else:
        print("- 预算到期后的本地重评：0 次")


def main():
    runs = load()
    for label in ("new", "old"):
        selected = [run for run in runs if run["set"] == label]
        if not selected:
            continue
        print(f"\n# {label}（{len(selected)} 次运行）")
        main_table(selected, label, "strict")
        main_table(selected, label, "task")
        by_category(selected, label)
        by_scenario(selected, label)
        sources(selected, label)
        operations(selected, label)
        deep_stats(label)


if __name__ == "__main__":
    main()
