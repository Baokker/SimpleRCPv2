"""C3c：统计 P5 的深判调用、失败模式与 T3 退回本地裁决的次数。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3c/tools/deep-stats.py

输入：
  C3c/P5/*.jsonl                                  守卫轨迹
  .test-workspaces/v3-c3c/records/*.json          --record-deep 记录（若已复制到 C3c/records 则读那里）
输出：
  C3c/deep-stats.json
"""
import collections
import glob
import json
import os
import statistics
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
C3C = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3c")
TRACES = os.path.join(C3C, "P5/*.jsonl")
RECORDS = [os.path.join(C3C, "records/*.json"), os.path.join(ROOT, ".test-workspaces/v3-c3c/records/*.json")]


def main():
    calls = collections.Counter()
    fallbacks = collections.Counter()
    reasons = collections.Counter()
    windows = collections.Counter()
    first = collections.Counter()
    first_then_cancel = 0
    for path in glob.glob(TRACES):
        events = [json.loads(line) for line in open(path) if line.strip()]
        reviews = [event["at"] for event in events if event.get("type") == "agent_review"]
        groups = collections.defaultdict(list)
        for event in events:
            if event.get("type") == "provider_call" and event.get("role") == "deep":
                calls[(event.get("point") or "unknown", event.get("status"))] += 1
                if event.get("point") == "T3":
                    prior = [review for review in reviews if review <= event["at"]]
                    groups[max(prior) if prior else None].append(event)
            if event.get("type") == "agent_analysis_fallback":
                fallbacks[(event.get("point"), event.get("localDecision"))] += 1
                reasons[event.get("reason")] += 1
        for items in groups.values():
            items.sort(key=lambda item: item["at"])
            windows[len(items)] += 1
            first[items[0].get("status")] += 1
            if items[0].get("status") == "invalid-format" and any(item.get("status") == "cancelled" for item in items):
                first_then_cancel += 1
    records = []
    for pattern in RECORDS:
        found = sorted(glob.glob(pattern))
        if found:
            records = [json.load(open(path)) for path in found]
            break
    finishes = collections.Counter()
    tokens = collections.defaultdict(list)
    for record in records:
        key = (record["request"]["thinking"], record["request"]["maxTokens"], record["response"]["finishReason"])
        finishes[key] += 1
        if record["response"]["completionTokens"] is not None:
            tokens[key].append(record["response"]["completionTokens"])
    summary = {
        "calls": {f"{point}/{status}": count for (point, status), count in sorted(calls.items())},
        "fallbacks": {f"{point}/{decision}": count for (point, decision), count in sorted(fallbacks.items())},
        "reasons": dict(reasons),
        "t3Windows": dict(windows),
        "t3FirstStatus": dict(first),
        "t3FirstTruncatedThenCancelled": first_then_cancel,
        "records": {f"{thinking}/{max_tokens}/{finish}": count for (thinking, max_tokens, finish), count in sorted(finishes.items())},
        "recordCompletionMedian": {f"{thinking}/{max_tokens}/{finish}": statistics.median(values) for (thinking, max_tokens, finish), values in tokens.items() if values},
    }
    with open(os.path.join(C3C, "deep-stats.json"), "w") as handle:
        json.dump(summary, handle, indent=1, ensure_ascii=False)
        handle.write("\n")
    print(json.dumps(summary, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
