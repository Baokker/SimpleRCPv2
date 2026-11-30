"""Verify the cached E1 main replay against the frozen v2 holdout summary.

The replay itself is the one already produced by the C2 run
(.test-workspaces/v3-c2/e1-main/results.json.gz); this script only compares
it, sample by sample, with docs/conflict-guard/experiment/v2/E1-human.
"""
import gzip
import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
V2 = os.path.join(ROOT, "docs/conflict-guard/experiment/v2")
REPLAY = os.path.join(ROOT, ".test-workspaces/v3-c2/e1-main/results.json.gz")
OUT = os.path.join(ROOT, "docs/conflict-guard/experiment/s1-real/e1-consistency.json")
FIELDS = ["samples", "conflicts", "safe", "escaped", "locked", "falseBlock", "safeWarn", "balancedAccuracy", "localDecisionRatio", "frozenPersonSeconds", "cacheMisses"]


def load(path):
    with gzip.open(path) as handle:
        return json.load(handle)


def summarize(policy):
    groups = policy["groups"]
    conflicts = [group for group in groups if group["outcome"]["truth"] == "lock"]
    safe = [group for group in groups if group["outcome"]["truth"] != "lock"]
    metrics = policy["metrics"]
    return {
        "samples": len(groups),
        "conflicts": len(conflicts),
        "safe": len(safe),
        "escaped": sum(bool(group["outcome"]["escaped"]) for group in conflicts),
        "locked": sum(group["outcome"]["decision"] == "lock" for group in conflicts),
        "falseBlock": sum(bool(group["outcome"]["overblocked"]) for group in safe),
        "safeWarn": sum(group["outcome"]["decision"] == "warn" for group in safe),
        "balancedAccuracy": (sum(group["outcome"]["decision"] == "lock" for group in conflicts) / len(conflicts) + (len(safe) - sum(bool(group["outcome"]["overblocked"]) for group in safe)) / len(safe)) / 2,
        "localDecisionRatio": metrics["localDecisionRatio"]["value"] if isinstance(metrics.get("localDecisionRatio"), dict) else metrics.get("localDecisionRatio"),
        "frozenPersonSeconds": metrics["frozenPersonSeconds"],
        "cacheMisses": policy["model"]["cacheMisses"],
    }


def decisions(policy):
    return {group["id"]: (group["outcome"]["decision"], bool(group["outcome"]["escaped"]), bool(group["outcome"]["overblocked"])) for group in policy["groups"]}


def relation_correct(policy):
    result = {}
    for group in policy["groups"]:
        outcome = group["outcome"]
        correct = outcome["decision"] == "lock" if outcome["truth"] == "lock" else not outcome["overblocked"]
        result[group["relationGroupId"]] = result.get(group["relationGroupId"], True) and correct
    return result


def main():
    replay = dict(load(REPLAY)["policies"])
    reference = json.load(open(os.path.join(V2, "E1-human/e1-holdout.json")))
    original = dict(load(os.path.join(V2, "E1-human/main/results.json.gz"))["policies"])
    result = {"source": os.path.relpath(REPLAY, ROOT), "policies": {}, "allMatch": True}
    for name, expected in reference["policies"].items():
        if name not in replay:
            result["policies"][name] = {"status": "notReplayed"}
            continue
        mine = summarize(replay[name])
        mismatched = {field: {"replayed": mine[field], "original": expected[field]} for field in FIELDS if abs((mine[field] or 0) - (expected[field] or 0)) > 1e-9}
        sample_mismatch = sorted(sample for sample, value in decisions(replay[name]).items() if value != decisions(original[name]).get(sample))
        group_mismatch = sorted(group for group, value in relation_correct(replay[name]).items() if value != reference["policies"][name]["relationCorrect"].get(group))
        status = not mismatched and not sample_mismatch and not group_mismatch
        result["policies"][name] = {"status": "identical" if status else "differs", "metrics": mine, "metricMismatch": mismatched, "perSampleMismatch": sample_mismatch, "relationGroupMismatch": group_mismatch}
        result["allMatch"] = result["allMatch"] and status
    with open(OUT, "w") as handle:
        json.dump(result, handle, indent=1, ensure_ascii=False)
        handle.write("\n")
    print(json.dumps({"allMatch": result["allMatch"], "mainPolicies": [name for name in result["policies"] if result["policies"][name]["status"] != "notReplayed"], "policies": {name: row["status"] for name, row in result["policies"].items()}}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
