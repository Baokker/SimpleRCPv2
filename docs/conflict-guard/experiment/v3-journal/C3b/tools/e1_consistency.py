"""C3b 约束 3（复制自 C2，只改输出目录与工作区路径）：用缓存回放重跑 E1 主实验与消融，逐项核对 v2/E1-human/e1-holdout.json。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C2/tools/e1_consistency.py

输入（回放产物，位于被忽略的 .test-workspaces）：
  .test-workspaces/v3-c2/e1-main/results.json.gz     P0、P1、P2、P3、P4、P*
  .test-workspaces/v3-c2/e1-ablation/results.json.gz  P4-no-four-state-typecheck
  v2/E1-human/e1-holdout.json                         原汇总
  v2/E1-human/main/results.json.gz、v2/E1-human/ablation/results.json.gz  原逐样本结果

输出：
  v3-journal/C2/e1-consistency.json
"""
import gzip
import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
V2 = os.path.join(ROOT, "docs/conflict-guard/experiment/v2")
C3B = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3b")
WORK = os.path.join(ROOT, ".test-workspaces/v3-c3b/e1")
FIELDS = ["samples", "conflicts", "safe", "escaped", "locked", "falseBlock", "safeWarn", "balancedAccuracy", "localDecisionRatio", "frozenPersonSeconds", "cacheMisses"]


def load(path):
    with gzip.open(path) as handle:
        return json.load(handle)


def summarize(policy):
    groups = policy["groups"]
    conflicts = [group for group in groups if group["outcome"]["truth"] == "lock"]
    safe = [group for group in groups if group["outcome"]["truth"] != "lock"]
    locked = sum(group["outcome"]["decision"] == "lock" for group in conflicts)
    false_block = sum(bool(group["outcome"]["overblocked"]) for group in safe)
    metrics = policy["metrics"]
    return {
        "samples": len(groups),
        "conflicts": len(conflicts),
        "safe": len(safe),
        "escaped": sum(bool(group["outcome"]["escaped"]) for group in conflicts),
        "locked": locked,
        "falseBlock": false_block,
        "safeWarn": sum(group["outcome"]["decision"] == "warn" for group in safe),
        "balancedAccuracy": (locked / len(conflicts) + (len(safe) - false_block) / len(safe)) / 2,
        "localDecisionRatio": metrics["localDecisionRatio"]["value"] if isinstance(metrics.get("localDecisionRatio"), dict) else metrics.get("localDecisionRatio"),
        "frozenPersonSeconds": metrics["frozenPersonSeconds"],
        "cacheMisses": policy["model"]["cacheMisses"],
    }


def relation_correct(policy):
    by_group = {}
    for group in policy["groups"]:
        outcome = group["outcome"]
        correct = outcome["decision"] == "lock" if outcome["truth"] == "lock" else not outcome["overblocked"]
        by_group[group["relationGroupId"]] = by_group.get(group["relationGroupId"], True) and correct
    return by_group


def decisions(policy):
    return {group["id"]: (group["outcome"]["decision"], bool(group["outcome"]["escaped"]), bool(group["outcome"]["overblocked"])) for group in policy["groups"]}


def main():
    replay = dict(load(os.path.join(WORK, "main/results.json.gz"))["policies"])
    ablation_path = os.path.join(WORK, "ablation/results.json.gz")
    if os.path.exists(ablation_path):
        replay.update(load(ablation_path)["policies"])
    reference = json.load(open(os.path.join(V2, "E1-human/e1-holdout.json")))
    original = dict(load(os.path.join(V2, "E1-human/main/results.json.gz"))["policies"])
    original.update(load(os.path.join(V2, "E1-human/ablation/results.json.gz"))["policies"])

    result = {"policies": {}, "allMatch": True}
    for name, expected in reference["policies"].items():
        if name not in replay:
            result["policies"][name] = {"status": "notReplayed"}
            result["allMatch"] = False
            continue
        mine = summarize(replay[name])
        mismatched = {field: {"replayed": mine[field], "original": expected[field]} for field in FIELDS if abs((mine[field] or 0) - (expected[field] or 0)) > 1e-9}
        sample_mismatch = sorted(sample for sample, value in decisions(replay[name]).items() if value != decisions(original[name]).get(sample))
        group_mismatch = sorted(group for group, value in relation_correct(replay[name]).items() if value != reference["policies"][name]["relationCorrect"].get(group))
        status = not mismatched and not sample_mismatch and not group_mismatch
        result["policies"][name] = {
            "status": "identical" if status else "differs",
            "metrics": mine,
            "metricMismatch": mismatched,
            "perSampleMismatch": sample_mismatch,
            "relationGroupMismatch": group_mismatch,
        }
        result["allMatch"] = result["allMatch"] and status

    with open(os.path.join(C3B, "e1-consistency.json"), "w") as handle:
        json.dump(result, handle, indent=1, ensure_ascii=False)
        handle.write("\n")

    print("| 策略 | 结果 | 缓存缺失 | 逐样本不一致 | 关系组不一致 |")
    print("|---|---|---:|---:|---:|")
    for name, row in result["policies"].items():
        if row["status"] == "notReplayed":
            print(f"| {name} | 未重跑 | - | - | - |")
            continue
        print(f"| {name} | {row['status']} | {row['metrics']['cacheMisses']} | {len(row['perSampleMismatch'])} | {len(row['relationGroupMismatch'])} |")
    print()
    print(f"allMatch={result['allMatch']}")
    for name, row in result["policies"].items():
        if row.get("metricMismatch"):
            print(name, json.dumps(row["metricMismatch"], ensure_ascii=False))
        if row.get("perSampleMismatch"):
            print(name, "samples", row["perSampleMismatch"])
        if row.get("relationGroupMismatch"):
            print(name, "groups", row["relationGroupMismatch"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
