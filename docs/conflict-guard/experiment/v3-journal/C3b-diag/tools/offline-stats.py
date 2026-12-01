"""C3b-diag：从 P5 守卫轨迹离线统计 T3 的修改对、深判次数、耗时与失败模式。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3b-diag/tools/offline-stats.py

输入（只读）：
  C3b/P5/*.jsonl          本次 P5（9 场景 × 3 轮）
  v2/E3-agent/A1/*.jsonl  v2 的 P5（8 场景 × 3 轮）

输出：
  C3b-diag/offline-stats.json  逐次运行的明细
  标准输出                     汇总表
"""
import collections
import glob
import json
import os
import statistics
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
DIAG = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3b-diag")
SOURCES = {
    "C3b": os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3b/P5/*.jsonl"),
    "v2": os.path.join(ROOT, "docs/conflict-guard/experiment/v2/E3-agent/A1/*.jsonl"),
}


def percentile(values, p):
    if not values:
        return None
    ordered = sorted(values)
    return ordered[max(0, min(len(ordered) - 1, int(round(p * (len(ordered) - 1)))))]


def analyse(path):
    events = []
    for line in open(path):
        try:
            events.append(json.loads(line))
        except ValueError:
            continue
    reviews = [event for event in events if event.get("type") == "agent_review"]
    t3_start = reviews[-1]["at"] if reviews else None
    writes = sum(1 for event in events if event.get("type") == "agent_write_attributed")
    proposals = 0
    if reviews:
        proposals = len((reviews[-1].get("proposals") or []))
    pairs = {event["pairId"] for event in events if event.get("type") == "pair_judged" and str(event.get("pairId", "")).startswith("T3:")}
    calls = []
    for event in events:
        if event.get("type") != "provider_call" or event.get("point") != "T3" or event.get("role") != "deep":
            continue
        latency = event.get("latencyMs") or 0
        calls.append({
            "status": event.get("status"),
            "latencyMs": latency,
            "endOffsetMs": (event["at"] - t3_start) if t3_start is not None else None,
            "startOffsetMs": (event["at"] - latency - t3_start) if t3_start is not None else None,
            "inputTokens": (event.get("usage") or {}).get("inputTokens"),
            "outputTokens": (event.get("usage") or {}).get("outputTokens"),
        })
    t2_inputs = [(event.get("usage") or {}).get("inputTokens") for event in events
                 if event.get("type") == "provider_call" and event.get("point") == "T2" and (event.get("usage") or {}).get("inputTokens")]
    statuses = collections.Counter(call["status"] for call in calls)
    invalid = statuses.get("invalid-format", 0)
    cancelled = statuses.get("cancelled", 0)
    if invalid and cancelled:
        mode = "truncation-then-cancel"
    elif cancelled:
        mode = "only-cancel"
    elif invalid:
        mode = "only-truncation"
    else:
        mode = "no-failure"
    return {
        "name": os.path.basename(path)[:-6],
        "writes": writes,
        "proposals": proposals,
        "pairs": len(pairs),
        "calls": calls,
        "statuses": dict(statuses),
        "failureMode": mode,
        "t2InputTokens": t2_inputs,
    }


def main():
    result = {}
    for label, pattern in SOURCES.items():
        runs = [analyse(path) for path in sorted(glob.glob(pattern))]
        result[label] = runs
        calls = [call for run in runs for call in run["calls"]]
        statuses = collections.Counter(call["status"] for call in calls)
        latencies = [call["latencyMs"] for call in calls]
        print(f"=== {label}：{len(runs)} 次运行")
        print(f"T3 修改对：{sum(run['pairs'] for run in runs)}，T3 深判：{len(calls)}，状态 {dict(statuses)}")
        print(f"耗时 ms：中位数 {statistics.median(latencies):.0f}，p90 {percentile(latencies, 0.9):.0f}，最大 {max(latencies):.0f}")
        modes = collections.Counter(run["failureMode"] for run in runs)
        print(f"失败模式（按运行）：{dict(modes)}")
        per_run = collections.Counter(run["pairs"] for run in runs)
        print(f"每次运行的 T3 修改对数分布：{dict(sorted(per_run.items()))}")
        print(f"每次运行 T3 深判数分布：{dict(sorted(collections.Counter(len(run['calls']) for run in runs).items()))}")
        print(f"每次运行 Agent 写入数：中位数 {statistics.median([run['writes'] for run in runs]):.1f}")
        t2 = [value for run in runs for value in run["t2InputTokens"]]
        t3 = [call["inputTokens"] for call in calls if call.get("inputTokens")]
        print(f"输入 token（成功调用）：T2 中位数 {statistics.median(t2) if t2 else None}，T3 中位数 {statistics.median(t3) if t3 else None}")
        budget_hits = [call for call in calls if call["status"] == "cancelled" and call.get("endOffsetMs") is not None and 59000 <= call["endOffsetMs"] <= 62000]
        print(f"在 60 秒预算边界被取消的调用：{len(budget_hits)} / {statuses.get('cancelled', 0)}")
        print()
    os.makedirs(DIAG, exist_ok=True)
    with open(os.path.join(DIAG, "offline-stats.json"), "w") as handle:
        json.dump(result, handle, indent=1, ensure_ascii=False)
        handle.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
