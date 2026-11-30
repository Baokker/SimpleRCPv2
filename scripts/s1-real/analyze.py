"""Analyze the s1-safe replay: false blocks, warnings, freezes, and tests.

Usage (repository root):
  python3 scripts/s1-real/analyze.py --results <results.json.gz> --dataset <s1-safe-v1> --out <analysis-dir>
"""
import argparse
import collections
import gzip
import json
import math
import os
import random
import statistics


def load(path):
    with gzip.open(path) as handle:
        return json.load(handle)


def wilson(successes, trials, z=1.96):
    if trials <= 0:
        return {"value": 0.0, "low": 0.0, "high": 0.0}
    value = successes / trials
    denominator = 1 + z * z / trials
    center = (value + z * z / (2 * trials)) / denominator
    margin = z * math.sqrt((value * (1 - value) + z * z / (4 * trials)) / trials) / denominator
    return {"value": value, "low": max(0.0, center - margin), "high": min(1.0, center + margin)}


def binom_two_sided(b, c):
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    return min(1.0, 2 * sum(math.comb(n, i) for i in range(0, k + 1)) / (2 ** n))


def policy_rows(policy):
    rows = []
    for group in policy["groups"]:
        outcome = group["outcome"]
        result = group.get("result", {})
        judgements = result.get("judgements", [])
        events = result.get("coordinationEvents", [])
        warned = any(item.get("verdict", {}).get("decision") == "warn" for item in judgements)
        warned = warned or any(event.get("type") == "t0_warning" for event in events)
        blocked = outcome.get("decision") == "lock" or bool(outcome.get("freezeCount")) or bool(outcome.get("frozenEdits"))
        rows.append({
            "id": group["id"],
            "relationGroupId": group["relationGroupId"],
            "project": group.get("project"),
            "blocked": blocked,
            "warned": warned,
            "decision": outcome.get("decision"),
            "overblocked": bool(outcome.get("overblocked")),
            "freezeCount": outcome.get("freezeCount", 0),
            "frozenEdits": outcome.get("frozenEdits", 0),
            "cardCount": outcome.get("cardCount", 0),
            "frozenPersonSeconds": outcome.get("frozenPersonSeconds", 0.0),
            "virtualDurationMs": outcome.get("virtualDurationMs", 0),
            "judgements": judgements,
            "events": events,
            "outcome": outcome
        })
    return rows


def summarize(rows):
    n = len(rows)
    blocked = sum(row["blocked"] for row in rows)
    warned = sum(row["warned"] for row in rows)
    frozen = [row["frozenPersonSeconds"] for row in rows]
    hours = sum(row["virtualDurationMs"] for row in rows) / 3_600_000
    return {
        "samples": n,
        "blocked": blocked,
        "blockedRate": wilson(blocked, n),
        "warned": warned,
        "warnedRate": wilson(warned, n),
        "frozenPersonSecondsSum": sum(frozen),
        "frozenPersonSecondsMedian": statistics.median(frozen) if frozen else 0,
        "freezeCount": sum(row["freezeCount"] for row in rows),
        "freezesPerHour": (sum(row["freezeCount"] for row in rows) / hours) if hours else None,
        "warningsPerHour": (sum(row["cardCount"] for row in rows) / hours) if hours else None,
        "virtualHours": hours,
    }


def mcnemar(rows_a, rows_b):
    by_id_b = {row["id"]: row for row in rows_b}
    b = c = 0
    for row in rows_a:
        other = by_id_b.get(row["id"])
        if not other:
            continue
        if row["blocked"] and not other["blocked"]:
            b += 1
        if other["blocked"] and not row["blocked"]:
            c += 1
    return {"policyOnly": b, "comparisonOnly": c, "p": binom_two_sided(b, c), "discordant": b + c}


def bootstrap_diff(rows_a, rows_b, repo_of, seed=20261130, repetitions=10000):
    by_repo = collections.defaultdict(list)
    by_id_b = {row["id"]: row for row in rows_b}
    for row in rows_a:
        other = by_id_b.get(row["id"])
        if other is None:
            continue
        by_repo[repo_of[row["relationGroupId"]]].append((row["blocked"], other["blocked"]))
    repos = sorted(by_repo)
    if not repos:
        return None
    rng = random.Random(seed)
    values = []
    for _ in range(repetitions):
        sample = [repo for repo in (rng.choice(repos) for _ in repos)]
        pairs = [pair for repo in sample for pair in by_repo[repo]]
        if not pairs:
            continue
        values.append(sum(a for a, _ in pairs) / len(pairs) - sum(b for _, b in pairs) / len(pairs))
    values.sort()
    return {"estimate": sum(a for pairs in by_repo.values() for a, _ in pairs) / sum(len(pairs) for pairs in by_repo.values()) - sum(b for pairs in by_repo.values() for _, b in pairs) / sum(len(pairs) for pairs in by_repo.values()),
            "low": values[int(0.025 * len(values))] if values else None,
            "high": values[int(0.975 * len(values)) - 1] if values else None,
            "repositories": len(repos), "repetitions": repetitions, "seed": seed}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--results", required=True)
    parser.add_argument("--dataset", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    report = load(args.results)
    samples = json.load(open(os.path.join(args.dataset, "samples.json")))
    repo_of = {sample["id"]: sample["repo"] for sample in samples}
    pair_of = {sample["id"]: bool(sample.get("pairForming")) for sample in samples}
    policies = report["policies"]
    all_rows = {name: policy_rows(policy) for name, policy in policies.items()}
    pair_rows = {name: [row for row in rows if pair_of.get(row["relationGroupId"], False)] for name, rows in all_rows.items()}
    output = {"policies": {}, "pairPolicies": {}, "mcnemar": {}, "bootstrap": {}, "p4Reasons": []}
    for name, rows in all_rows.items():
        summary = summarize(rows)
        policy = policies[name]
        summary["localDecisionRatio"] = policy["metrics"].get("localDecisionRatio", {}).get("value") if isinstance(policy["metrics"].get("localDecisionRatio"), dict) else policy["metrics"].get("localDecisionRatio")
        summary["modelCalls"] = policy["model"].get("httpCalls", 0)
        summary["modelTasks"] = policy["model"].get("tasks", 0)
        summary["cacheMisses"] = policy["model"].get("cacheMisses", 0)
        summary["costUsd"] = sum(call.get("costUsd", 0) for call in policy["model"].get("calls", []))
        output["policies"][name] = summary
        output["pairPolicies"][name] = summarize(pair_rows[name])
    for name in ["P1", "P2", "P3"]:
        if name in all_rows and "P4" in all_rows:
            output["mcnemar"][f"{name}:P4"] = mcnemar(all_rows[name], all_rows["P4"])
            output["bootstrap"][f"{name}:P4"] = bootstrap_diff(all_rows[name], all_rows["P4"], repo_of)
    for row in all_rows.get("P4", []):
        if not (row["blocked"] or row["warned"]):
            continue
        reasons = []
        for judgement in row["judgements"]:
            verdict = judgement.get("verdict", {})
            if verdict.get("decision") in ("lock", "warn"):
                reasons.append({
                    "decision": verdict.get("decision"),
                    "ruleId": verdict.get("ruleId"),
                    "summary": verdict.get("summary"),
                    "zone": verdict.get("zone"),
                    "adjudication": verdict.get("adjudication", {}).get("userExplanation") if verdict.get("adjudication") else None,
                    "pair": {
                        "left": judgement.get("pair", {}).get("left", {}).get("symbol"),
                        "right": judgement.get("pair", {}).get("right", {}).get("symbol")
                    }
                })
        for event in row["events"]:
            if event.get("type") == "t0_warning":
                reasons.append({"decision": "warn", "ruleId": "t0-warning", "summary": event.get("summary") or "T0 warning"})
        output["p4Reasons"].append({"id": row["relationGroupId"], "project": row["project"], "blocked": row["blocked"], "warned": row["warned"], "decision": row["decision"], "reasons": reasons})
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "analysis.json"), "w") as handle:
        json.dump(output, handle, indent=1, ensure_ascii=False)
        handle.write("\n")

    def pct(value):
        return f"{value * 100:.1f}%" if value is not None else "N/A"

    lines = ["# s1-safe analysis", "", "## All samples", "", "| Policy | Samples | Blocked | Block rate (95% Wilson) | Warned | Warn rate | Frozen person-s | Freezes/hour | Warnings/hour | Local | Model calls |", "|---|---:|---:|---|---:|---|---:|---:|---:|---:|---:|"]
    for name, summary in output["policies"].items():
        rate = summary["blockedRate"]
        lines.append(f"| {name} | {summary['samples']} | {summary['blocked']} | {pct(rate['value'])} [{pct(rate['low'])}, {pct(rate['high'])}] | {summary['warned']} | {pct(summary['warnedRate']['value'])} | {summary['frozenPersonSecondsSum']:.1f} | {summary['freezesPerHour'] or 0:.2f} | {summary['warningsPerHour'] or 0:.2f} | {pct(summary['localDecisionRatio'])} | {summary['modelCalls']} |")
    lines += ["", "## Pair-forming samples", "", "| Policy | Samples | Blocked | Block rate (95% Wilson) | Warned | Frozen person-s |", "|---|---:|---:|---|---:|---:|"]
    for name, summary in output["pairPolicies"].items():
        rate = summary["blockedRate"]
        lines.append(f"| {name} | {summary['samples']} | {summary['blocked']} | {pct(rate['value'])} [{pct(rate['low'])}, {pct(rate['high'])}] | {summary['warned']} | {summary['frozenPersonSecondsSum']:.1f} |")
    lines += ["", "## McNemar and bootstrap", ""]
    for key, row in output["mcnemar"].items():
        boot = output["bootstrap"].get(key)
        lines.append(f"- {key}: discordant {row['policyOnly']}/{row['comparisonOnly']}, exact p={row['p']:.4g}; bootstrap diff {pct(boot['estimate'])} [{pct(boot['low'])}, {pct(boot['high'])}]" if boot else f"- {key}: p={row['p']:.4g}")
    lines += ["", "## P4 block/warn reasons", ""]
    for row in output["p4Reasons"]:
        lines.append(f"- {row['id']} ({row['project']}): {'block' if row['blocked'] else 'warn'}; " + "; ".join(f"{reason.get('ruleId')}: {reason.get('summary')}" for reason in row["reasons"]))
    with open(os.path.join(args.out, "analysis.md"), "w") as handle:
        handle.write("\n".join(lines) + "\n")
    print(json.dumps({name: {"blocked": summary["blocked"], "samples": summary["samples"], "warned": summary["warned"]} for name, summary in output["policies"].items()}, ensure_ascii=False))


if __name__ == "__main__":
    main()
