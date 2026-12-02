"""C3b：由 judgements.json 生成报告用的表。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3b/tools/report-tables.py
"""
import collections
import glob
import json
import os
import statistics
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
C3C = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3c")
C3B = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3b")
CONDITIONS = ["P0", "P2-agent", "P3", "P3-full", "P5", "P5-before"]
LABEL = {"P0": "关闭", "P2-agent": "静态依赖", "P3": "本地规则（rules）", "P3-full": "本地规则 + 完整干预", "P5": "完整方案（修正后）", "P5-before": "完整方案（修正前）"}
CATEGORIES = ["人与 Agent", "同属主两个 Agent", "跨属主：报价字段改名", "跨属主：延迟改单位", "跨属主：税额改单位"]
SCENARIOS = [
    "human-agent-pricing-signature", "human-agent-capacity-field", "human-agent-layout-metrics", "human-agent-retry-delay",
    "same-owner-budget-field", "same-owner-retry-helper",
    "cross-owner-quote-rename", "cross-owner-delay-seconds", "cross-owner-tax-cents",
]


def main():
    data = json.load(open(os.path.join(C3C, "judgements.json")))
    runs = data["conditions"]
    for key, title in (("outcome", "严格口径"), ("outcomeTask", "任务口径")):
        print(f"## 主表（{title}）\n")
        print("| 条件 | 判定 | 类别 | accepted | conflicting | 安全失败 | 其他失败 | 无法判定 | 运行数 |")
        print("|---|---|---|---:|---:|---:|---:|---:|---:|")
        for condition in CONDITIONS:
            items = runs.get(condition, [])
            for category in CATEGORIES:
                rows = [row for row in items if row["category"] == category]
                if not rows:
                    continue
                counts = collections.Counter(row[key] for row in rows)
                print(f"| {condition} | {LABEL[condition]} | {category} | {counts.get('accepted', 0)} | {counts.get('conflicting', 0)} | {counts.get('safe-failure', 0)} | {counts.get('other-failure', 0)} | {counts.get('unknown', 0)} | {len(rows)} |")
            counts = collections.Counter(row[key] for row in items)
            print(f"| {condition} | {LABEL[condition]} | **合计** | {counts.get('accepted', 0)} | {counts.get('conflicting', 0)} | {counts.get('safe-failure', 0)} | {counts.get('other-failure', 0)} | {counts.get('unknown', 0)} | {len(items)} |")
        print()

    print("## 按场景聚合（严格口径 accepted/conflicting/其他）\n")
    print("| 场景 | " + " | ".join(CONDITIONS) + " |")
    print("|---|" + "---|" * len(CONDITIONS))
    for scenario in SCENARIOS:
        cells = []
        for condition in CONDITIONS:
            rows = [row for row in runs.get(condition, []) if row["scenario"] == scenario]
            if not rows:
                cells.append("-")
                continue
            accepted = sum(1 for row in rows if row["outcome"] == "accepted")
            conflicting = sum(1 for row in rows if row["outcome"] == "conflicting")
            cells.append(f"{accepted}/{conflicting}/{len(rows) - accepted - conflicting}（{len(rows)}）")
        print(f"| {scenario} | " + " | ".join(cells) + " |")
    print()

    print("## conflicting 运行的来源（严格口径）\n")
    print("| 条件 | conflicting | 来源 1 新写 | 来源 2 拒绝或撤回后恢复 | 来源 3 从未改过 | 来源 4 其他 | 无法定位 |")
    print("|---|---:|---:|---:|---:|---:|---:|")
    for condition in CONDITIONS:
        rows = [row for row in runs.get(condition, []) if row["outcome"] == "conflicting"]
        sources = collections.Counter(row.get("source") for row in rows)
        unknown = sources.get(None, 0)
        print(f"| {condition} | {len(rows)} | {sources.get(1, 0)} | {sources.get(2, 0)} | {sources.get(3, 0)} | {sources.get(4, 0)} | {unknown} |")
    print()

    print("### 来源 2 的每一次\n")
    print("| 运行 | 场景 | 轮次 | 文件:行 | 不一致代码 | 证据 |")
    print("|---|---|---:|---|---|---|")
    found = 0
    for condition in CONDITIONS:
        for row in runs.get(condition, []):
            if row["outcome"] != "conflicting" or row.get("source") != 2:
                continue
            for line in (row.get("sourceEvidence") or {}).get("lines", []):
                if line.get("source") != 2:
                    continue
                found += 1
                evidence = {key: value for key, value in line.items() if key not in ("file", "line", "text", "source")}
                print(f"| {row['name']} | {row['scenario']} | {row['round']} | {line['file']}:{line['line']} | `{line['text'][:70]}` | `{json.dumps(evidence, ensure_ascii=False)[:200]}` |")
    if not found:
        print("| — | — | — | — | — | — |")
    print()

    def trace_stats(condition):
        """等待时间与模型调用直接从守卫轨迹统计，避免与逐次记录不一致。"""
        base = C3C if condition == "P5" else C3B if condition in ("P0", "P3-full", "P5-before") else os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3")
        directory = "P5" if condition == "P5-before" else condition
        waits, calls = [], collections.Counter()
        for path in glob.glob(os.path.join(base, directory, "*.jsonl")):
            opened = {}
            for line in open(path):
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if event.get("type") == "arbitration_opened":
                    opened[event["card"]["id"]] = event["at"]
                elif event.get("type") == "arbitration_resolved" and event["card"]["id"] in opened:
                    waits.append((event["at"] - opened.pop(event["card"]["id"])) / 1000)
                elif event.get("type") == "provider_call":
                    calls[(event.get("purpose") or "judgement", event.get("status"))] += 1
        return waits, calls

    print("## 被拒写入、等待与模型调用\n")
    print("| 条件 | 运行 | 被拒写入 | 兼容（误拒） | 只按旧契约 | 撤回块 | 卡片 | 等待中位数 s | 等待范围 s | 判定调用 | 意图复核 | 折中建议 |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|")
    for condition in CONDITIONS:
        rows = runs.get(condition, [])
        if not rows:
            continue
        rejected = sum(row.get("rejectedWrites", 0) for row in rows)
        compatible = sum(row.get("rejectedCompatible", 0) for row in rows)
        stale = sum(row.get("rejectedStale", 0) for row in rows)
        reverted = sum(row.get("revertedBlocks", 0) for row in rows)
        waits, statuses = trace_stats(condition)
        calls = collections.Counter()
        for (purpose, _status), count in statuses.items():
            calls[purpose] += count
        median = f"{statistics.median(waits):.1f}" if waits else "-"
        span = f"{min(waits):.1f}–{max(waits):.1f}" if waits else "-"
        print(f"| {condition} | {len(rows)} | {rejected} | {compatible} | {stale} | {reverted} | {len(waits)} | {median} | {span} | {calls.get('judgement', 0)} | {calls.get('intent-review', 0)} | {calls.get('compromise', 0)} |")
    print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
