"""C2：从 P4 回放结果计算论文 Table IV 的 GreyLock 行。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C2/tools/c2_metrics.py

输入：
  v3-journal/C2/round-{1,2,3}/P4/results.json.gz  本轮新回放
  v2/E1-human/main/results.json.gz                原 E1 主实验（P2 与 P4 的对照）
  v2/E1-human/e1-holdout.json                     原 E1 汇总

输出：
  v3-journal/C2/c2-rounds.json                    逐轮指标、均值与范围、相对 P2 的差值
  标准输出的 Markdown 表格
"""
import gzip
import json
import os
import statistics
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
V2 = os.path.join(ROOT, "docs/conflict-guard/experiment/v2")
C2 = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C2")
ROUNDS = [1, 2, 3]


def load(path):
    with gzip.open(path) as handle:
        return json.load(handle)


def correct(outcome, mode):
    if outcome["truth"] == "lock":
        return outcome["decision"] == "lock" if mode == "strict" else not outcome["escaped"]
    if mode == "strict":
        return not outcome["overblocked"]
    return (not outcome["overblocked"]) and outcome["decision"] != "warn"


def balanced_accuracy(outcomes, mode):
    conflicts = [item for item in outcomes if item["truth"] == "lock"]
    safe = [item for item in outcomes if item["truth"] != "lock"]
    return (sum(correct(item, mode) for item in conflicts) / len(conflicts) + sum(correct(item, mode) for item in safe) / len(safe)) / 2


def summarize(policy):
    outcomes = [group["outcome"] for group in policy["groups"]]
    conflicts = [item for item in outcomes if item["truth"] == "lock"]
    safe = [item for item in outcomes if item["truth"] != "lock"]
    metrics = policy["metrics"]
    return {
        "samples": len(outcomes),
        "conflicts": len(conflicts),
        "safe": len(safe),
        "lateNotice": sum(bool(item["escaped"]) for item in conflicts),
        "blocked": sum(item["decision"] == "lock" for item in conflicts),
        "falseBlocks": sum(bool(item["overblocked"]) for item in safe),
        "safeWarned": sum(item["decision"] == "warn" for item in safe),
        "balancedAccuracyStrict": balanced_accuracy(outcomes, "strict"),
        "balancedAccuracyEffective": balanced_accuracy(outcomes, "effective"),
        "localDecisionRatio": metrics["localDecisionRatio"]["value"] if isinstance(metrics.get("localDecisionRatio"), dict) else metrics.get("localDecisionRatio"),
        "frozenPersonSeconds": metrics["frozenPersonSeconds"],
        "cacheMisses": policy["model"]["cacheMisses"],
        "modelTasks": policy["model"]["tasks"],
        "successfulModelTasks": policy["model"]["successful"],
        "httpCalls": policy["model"]["httpCalls"],
        "decisions": {group["id"]: group["outcome"]["decision"] for group in policy["groups"]},
        "perSample": {
            group["id"]: {
                "decision": group["outcome"]["decision"],
                "escaped": bool(group["outcome"]["escaped"]),
                "overblocked": bool(group["outcome"]["overblocked"]),
                "truth": group["outcome"]["truth"],
                "relationGroupId": group["relationGroupId"],
            }
            for group in policy["groups"]
        },
    }


def main():
    reference = load(os.path.join(V2, "E1-human/main/results.json.gz"))["policies"]
    holdout = json.load(open(os.path.join(V2, "E1-human/e1-holdout.json")))
    p2 = summarize(reference["P2"])
    p4Reference = summarize(reference["P4"])

    rounds = {}
    for index in ROUNDS:
        path = os.path.join(C2, f"round-{index}/P4/results.json.gz")
        if not os.path.exists(path):
            continue
        rounds[index] = summarize(load(path)["policies"]["P4"])

    # 第 1 轮必须与原 E1 主实验的 P4 逐样本一致，用来验证复制的缓存可用。
    verification = {"compared": False}
    if 1 in rounds:
        differing = sorted(sample for sample, item in rounds[1]["perSample"].items() if item != p4Reference["perSample"][sample])
        missing = sorted(set(p4Reference["perSample"]) - set(rounds[1]["perSample"]))
        extra = sorted(set(rounds[1]["perSample"]) - set(p4Reference["perSample"]))
        fields = ["samples", "conflicts", "safe", "lateNotice", "blocked", "falseBlocks", "safeWarned", "balancedAccuracyStrict", "balancedAccuracyEffective", "frozenPersonSeconds"]
        aggregate = {field: [rounds[1][field], p4Reference[field]] for field in fields if rounds[1][field] != p4Reference[field]}
        holdoutRow = holdout["policies"]["P4"]
        holdoutCheck = {
            "lateNotice": [rounds[1]["lateNotice"], holdoutRow["escaped"]],
            "blocked": [rounds[1]["blocked"], holdoutRow["locked"]],
            "falseBlocks": [rounds[1]["falseBlocks"], holdoutRow["falseBlock"]],
            "safeWarned": [rounds[1]["safeWarned"], holdoutRow["safeWarn"]],
            "balancedAccuracyStrict": [rounds[1]["balancedAccuracyStrict"], holdoutRow["balancedAccuracy"]],
            "localDecisionRatio": [rounds[1]["localDecisionRatio"], holdoutRow["localDecisionRatio"]],
            "frozenPersonSeconds": [rounds[1]["frozenPersonSeconds"], holdoutRow["frozenPersonSeconds"]],
        }
        verification = {
            "compared": True,
            "perSampleIdentical": not differing and not missing and not extra,
            "differingSamples": differing,
            "missingSamples": missing,
            "extraSamples": extra,
            "aggregateMismatch": aggregate,
            "e1HoldoutMismatch": {key: value for key, value in holdoutCheck.items() if abs(value[0] - value[1]) > 1e-9},
        }

    summary = {}
    if rounds:
        fields = ["lateNotice", "blocked", "falseBlocks", "safeWarned", "balancedAccuracyStrict", "balancedAccuracyEffective", "localDecisionRatio", "frozenPersonSeconds"]
        summary = {
            field: {
                "mean": statistics.fmean(rounds[index][field] for index in rounds),
                "min": min(rounds[index][field] for index in rounds),
                "max": max(rounds[index][field] for index in rounds),
                "range": max(rounds[index][field] for index in rounds) - min(rounds[index][field] for index in rounds),
            }
            for field in fields
        }

    deltas = {
        index: {
            "strict": rounds[index]["balancedAccuracyStrict"] - p2["balancedAccuracyStrict"],
            "effective": rounds[index]["balancedAccuracyEffective"] - p2["balancedAccuracyEffective"],
        }
        for index in rounds
    }

    # 轮间决定不一致的样本：给出样本、真值、三轮决定。
    flips = {}
    if len(rounds) > 1:
        for sample, item in rounds[min(rounds)]["perSample"].items():
            decisions = [rounds[index]["perSample"][sample]["decision"] for index in rounds]
            if len(set(decisions)) > 1:
                flips[sample] = {"relationGroupId": item["relationGroupId"], "truth": item["truth"], "decisions": decisions}

    output = {
        "policy": "P4",
        "strategy": "G3a",
        "dataset": "d1-v4 holdout",
        "reference": {"P4": {key: value for key, value in p4Reference.items() if key not in ("perSample", "decisions")}, "P2": {key: value for key, value in p2.items() if key not in ("perSample", "decisions")}},
        "rounds": {index: {key: value for key, value in rounds[index].items() if key not in ("perSample", "decisions")} for index in rounds},
        "summary": summary,
        "deltaVsP2": deltas,
        "roundOneVerification": verification,
        "decisionFlips": flips,
    }
    with open(os.path.join(C2, "c2-rounds.json"), "w") as handle:
        json.dump(output, handle, indent=1, ensure_ascii=False)
        handle.write("\n")

    def percent(value):
        return "n/a" if value is None else f"{value * 100:.1f}%"

    print("| Round | Late notice | Blocked | False blocks | Safe warned | BA effective | BA strict | Local | Frozen (person-s) | Cache misses |")
    print("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
    rows = [(f"Round {index}", rounds[index]) for index in sorted(rounds)] + [("Original (v2)", p4Reference)]
    for name, item in rows:
        print(f"| {name} | {item['lateNotice']}/{item['conflicts']} | {item['blocked']}/{item['conflicts']} | {item['falseBlocks']}/{item['safe']} | {item['safeWarned']}/{item['safe']} | {percent(item['balancedAccuracyEffective'])} | {percent(item['balancedAccuracyStrict'])} | {percent(item['localDecisionRatio'])} | {item['frozenPersonSeconds']:,.0f} | {item['cacheMisses']} |")
    if summary:
        def span(field, fmt):
            return f"{fmt(summary[field]['mean'])} ({fmt(summary[field]['min'])}–{fmt(summary[field]['max'])})"
        print(f"| **Mean (range)** | {span('lateNotice', lambda v: f'{v:.2f}')}/42 | {span('blocked', lambda v: f'{v:.2f}')}/42 | {span('falseBlocks', lambda v: f'{v:.2f}')}/94 | {span('safeWarned', lambda v: f'{v:.2f}')}/94 | {span('balancedAccuracyEffective', percent)} | {span('balancedAccuracyStrict', percent)} | {span('localDecisionRatio', percent)} | {span('frozenPersonSeconds', lambda v: f'{v:,.0f}')} | |")
        print()
        print(f"Dependency locking (P2) strict {percent(p2['balancedAccuracyStrict'])}, effective {percent(p2['balancedAccuracyEffective'])}")
        for index in sorted(rounds):
            print(f"Round {index} vs P2: strict {deltas[index]['strict'] * 100:+.1f} pp, effective {deltas[index]['effective'] * 100:+.1f} pp")
        meanStrict = summary["balancedAccuracyStrict"]["mean"] - p2["balancedAccuracyStrict"]
        meanEffective = summary["balancedAccuracyEffective"]["mean"] - p2["balancedAccuracyEffective"]
        print(f"Mean vs P2: strict {meanStrict * 100:+.1f} pp, effective {meanEffective * 100:+.1f} pp")
    print()
    print(f"Round-1 verification: {json.dumps(verification, ensure_ascii=False)}")
    if flips:
        print(f"Decision flips across rounds: {len(flips)}")
        for sample, item in sorted(flips.items()):
            print(f"  {sample} ({item['relationGroupId']}, {item['truth']}): {item['decisions']}")
    else:
        print("Decision flips across rounds: 0")
    return 0


if __name__ == "__main__":
    sys.exit(main())
