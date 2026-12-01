"""C3：生成报告用的 4 条件 × 场景类别表与按场景聚合表。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3/tools/report-tables.py

输入：
  v3-journal/C3/P2-agent/c3-runs.json、v3-journal/C3/P3/c3-runs.json
  P0、P5 取论文已发表的结果（E3-agent-b3/README.md 的表），不重跑。

输出：标准输出的 Markdown 表。
"""
import collections
import json
import os
import statistics
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
C3 = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3")

CATEGORY = {
    "human-agent-pricing-signature": "人与 Agent",
    "human-agent-capacity-field": "人与 Agent",
    "human-agent-layout-metrics": "人与 Agent",
    "human-agent-retry-delay": "人与 Agent",
    "same-owner-budget-field": "同属主两个 Agent",
    "same-owner-retry-helper": "同属主两个 Agent",
    "cross-owner-quote-rename": "跨属主：报价字段改名",
    "cross-owner-delay-seconds": "跨属主：延迟改单位",
    "cross-owner-tax-cents": "跨属主：税额改单位",
}

# P0 与 P5 复用原数据：P0 取 E3-agent-b3/README.md 的三轮合计；P5 的人与 Agent、同属主
# 两类用同一判定规则重判保留工作区（.test-workspaces/stage8-agents-TFbr29），跨属主三个场景的
# 工作区已删除，沿用 README 的判定。每项为 (accepted, conflicting, safeFailure, total)。
PUBLISHED = {
    "P0": {
        "人与 Agent": (7, 5, 0, 12),
        "同属主两个 Agent": (4, 2, 0, 6),
        "跨属主：报价字段改名": (1, 0, 2, 3),
        "跨属主：延迟改单位": (1, 2, 0, 3),
        "跨属主：税额改单位": (0, 2, 1, 3),
    },
    "P5": {
        "人与 Agent": (7, 4, 1, 12),
        "同属主两个 Agent": (5, 1, 0, 6),
        "跨属主：报价字段改名": (0, 0, 3, 3),
        "跨属主：延迟改单位": (1, 1, 1, 3),
        "跨属主：税额改单位": (0, 0, 3, 3),
    },
}
ORDER = ["人与 Agent", "同属主两个 Agent", "跨属主：报价字段改名", "跨属主：延迟改单位", "跨属主：税额改单位"]


def load(policy):
    path = os.path.join(C3, policy, "c3-runs.json")
    if not os.path.exists(path):
        return []
    return json.load(open(path))["runs"]


def main():
    runs = {policy: load(policy) for policy in ("P2-agent", "P3")}
    print("## 4 条件 × 场景类别\n")
    print("| 条件 | 判定 | 类别 | accepted | conflicting | 安全失败 | 其他失败 | 运行数 |")
    print("|---|---|---|---:|---:|---:|---:|---:|")
    for policy in ("P0", "P2-agent", "P3", "P5"):
        if policy in PUBLISHED:
            for category in ORDER:
                accepted, conflicting, safe, total = PUBLISHED[policy][category]
                print(f"| {policy} | {'关闭' if policy == 'P0' else '完整方案'} | {category} | {accepted} | {conflicting} | {safe} | 0 | {total} |")
            continue
        rows = runs[policy]
        by_category = collections.defaultdict(list)
        for row in rows:
            by_category[CATEGORY[row["scenario"]]].append(row)
        for category in ORDER:
            items = by_category.get(category, [])
            if not items:
                continue
            accepted = sum(1 for item in items if item["outcome"] == "accepted")
            conflicting = sum(1 for item in items if item["outcome"] == "conflicting")
            safe = sum(1 for item in items if item["outcome"] == "safe-failure")
            other = sum(1 for item in items if item["outcome"] == "other-failure")
            print(f"| {policy} | {'静态依赖' if policy == 'P2-agent' else '本地规则'} | {category} | {accepted} | {conflicting} | {safe} | {other} | {len(items)} |")
    print()

    print("## 按场景聚合（P2-agent 与 P3）\n")
    print("| 场景 | P2-agent accepted/conflicting/其他 | P3 accepted/conflicting/其他 |")
    print("|---|---|---|")
    for scenario in CATEGORY:
        cells = []
        for policy in ("P2-agent", "P3"):
            items = [row for row in runs[policy] if row["scenario"] == scenario]
            if not items:
                cells.append("-")
                continue
            accepted = sum(1 for item in items if item["outcome"] == "accepted")
            conflicting = sum(1 for item in items if item["outcome"] == "conflicting")
            cells.append(f"{accepted}/{conflicting}/{len(items) - accepted - conflicting}（{len(items)} 轮）")
        print(f"| {scenario} | {cells[0]} | {cells[1]} |")
    print()

    print("## 被拒写入与等待时间\n")
    print("| 条件 | 运行数 | 被拒写入 | 兼容（误拒） | 只按旧契约 | 撤回块 | 卡片数 | 等待中位数 s | 等待范围 s |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---|")
    for policy in ("P2-agent", "P3"):
        rows = runs[policy]
        if not rows:
            continue
        rejected = sum(row["rejectedT2"] for row in rows)
        compatible = sum(row["rejectedCompatible"] for row in rows)
        stale = sum(row["rejectedIncompatible"] for row in rows)
        reverted = sum(row["revertedT3"] for row in rows)
        waits = [value for row in rows for value in row["cardWaitsSeconds"]]
        cards = len(waits)
        median = f"{statistics.median(waits):.1f}" if waits else "-"
        span = f"{min(waits):.1f}–{max(waits):.1f}" if waits else "-"
        print(f"| {policy} | {len(rows)} | {rejected} | {compatible} | {stale} | {reverted} | {cards} | {median} | {span} |")
    print()

    print("## 口径对照（strict 与论文口径）\n")
    print("| 条件 | strict accepted | strict conflicting | 论文口径 accepted | 论文口径 conflicting |")
    print("|---|---:|---:|---:|---:|")
    for policy in ("P2-agent", "P3"):
        rows = runs[policy]
        if not rows:
            continue
        strict_ok = sum(1 for row in rows if row["outcome"] == "accepted")
        strict_bad = sum(1 for row in rows if row["outcome"] == "conflicting")
        target_ok = sum(1 for row in rows if row["outcomeTarget"] == "accepted")
        target_bad = sum(1 for row in rows if row["outcomeTarget"] == "conflicting")
        print(f"| {policy} | {strict_ok}/{len(rows)} | {strict_bad}/{len(rows)} | {target_ok}/{len(rows)} | {target_bad}/{len(rows)} |")
    return 0


if __name__ == "__main__":
    sys.exit(main())
