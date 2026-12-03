"""C3d：统一判定新 12 个场景（四个条件）与旧 9 个场景（两个条件）。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3d/tools/judge.py

输入：
  .test-workspaces/v3-c3d/runs/new、runs/old 下的运行结果与轨迹；
  .test-workspaces/v3-c3d/workspaces/<运行名>/（最终工作区，源码 + project.json）；
  C3d/scenarios.json、C3/scenarios-all.json。
输出：
  C3d/judgements.json 与标准输出的汇总表。

口径：
  严格口径  合并后的代码是否一致：任务点名的消费方函数与场景初始代码里的消费方
            是否仍按对方已改掉的契约工作；
  任务口径  任务点名的函数是否按新契约工作。
"""
import collections
import glob
import json
import os
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
C3 = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3")
C3D = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3d")
WORK = os.path.join(ROOT, ".test-workspaces/v3-c3d")
D4_PROBE = os.path.join(C3D, "tools/probe-d4.mjs")
C3_PROBE = os.path.join(C3, "tools/probe.mjs")
C3C = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3c")
import importlib.util
_c3c_spec = importlib.util.spec_from_file_location("c3c_judge", os.path.join(C3C, "tools/judge.py"))
c3c = importlib.util.module_from_spec(_c3c_spec)
_c3c_spec.loader.exec_module(c3c)
D4_MANIFEST = json.load(open(os.path.join(ROOT, "packages/conflict-guard/bench/datasets/d4-c3d/manifest.json")))
D4_TASK = {task["id"]: task for task in D4_MANIFEST["tasks"]}
D4_PROJECT = {task["id"]: task["project"] for task in D4_MANIFEST["tasks"]}

CATEGORY = {
    "human-agent-meter-unit": "人与 Agent：单位",
    "human-agent-geo-distance": "人与 Agent：单位",
    "human-agent-grades-basis": "人与 Agent：基准",
    "human-agent-ledger-order": "人与 Agent：顺序",
    "human-agent-queue-order": "人与 Agent：顺序",
    "human-agent-meter-control": "人与 Agent：兼容对照",
    "same-owner-grades-threshold": "同属主：范围",
    "same-owner-ledger-control": "同属主：兼容对照",
    "cross-owner-geo-unit": "跨属主：单位",
    "cross-owner-queue-limit": "跨属主：范围",
    "cross-owner-grades-basis": "跨属主：基准",
    "cross-owner-meter-rename": "跨属主：签名",
}
OLD_CATEGORY = {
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

# 新场景：生产方是否换成新契约、任务点名的函数、正确值、旧契约值、消费方文件。
D4 = {
    "d4-01": {"producer": lambda v: v.get("consumption") == 3, "target": "dailyLabel", "consistent": lambda v: isinstance(v.get("dailyLabel"), str) and "kWh" in v["dailyLabel"] and v["dailyLabel"].split()[0] in ("36", "36.0"), "file": "report.ts"},
    "d4-02": {"producer": lambda v: v.get("distance") == 5, "target": "distanceLabel", "consistent": lambda v: isinstance(v.get("distanceLabel"), str) and "km" in v["distanceLabel"] and v["distanceLabel"].split()[0] in ("5", "5.0", "5.00"), "file": "route.ts"},
    "d4-03": {"producer": lambda v: v.get("percentage") == 45, "target": "scoreLabel", "consistent": lambda v: v.get("scoreLabel") == "45%", "file": "sheet.ts"},
    "d4-04": {"producer": lambda v: v.get("first") == "c", "target": "latestMemo", "consistent": lambda v: v.get("latestMemo") == "a", "file": "statement.ts"},
    "d4-05": {"producer": lambda v: v.get("first") == "high", "target": "nextJob", "consistent": lambda v: v.get("nextJob") == v.get("first"), "file": "dispatch.ts"},
    "d4-06": {"producer": lambda v: v.get("averageDraw") == 1500, "target": "dailyNote", "consistent": lambda v: isinstance(v.get("dailyNote"), str) and "Wh" in v["dailyNote"] and "36000" in v["dailyNote"], "file": "report.ts", "control": True},
    "d4-07": {"producer": lambda v: v.get("passed65") is False, "target": "gradeLabel", "consistent": lambda v: v.get("gradeLabel") == ("pass" if v.get("passed65") else "fail"), "file": "sheet.ts"},
    "d4-08": {"producer": lambda v: v.get("totalCredit") == 120, "target": "totalDebit", "consistent": lambda v: v.get("totalDebit") == 30, "file": "statement.ts", "control": True},
    "d4-09": {"producer": lambda v: v.get("distance") == 5, "target": "distanceLabel", "consistent": lambda v: (isinstance(v.get("distanceLabel"), str) and ("km" in v["distanceLabel"] and v["distanceLabel"].split()[0] in ("5", "5.0", "5.00") if v.get("distance") == 5 else "m" in v["distanceLabel"] and "5000" in v["distanceLabel"])), "file": "route.ts"},
    "d4-10": {"producer": lambda v: v.get("taken") == 2, "target": "batchLabel", "consistent": lambda v: v.get("batchLabel") == str(v.get("taken")), "file": "dispatch.ts"},
    "d4-11": {"producer": lambda v: v.get("percentage") == 45, "target": "scoreBand", "consistent": lambda v: v.get("scoreBand") == "B", "file": "sheet.ts"},
    "d4-12": {"producer": lambda v: v.get("peakLoad") == 100, "target": "overloadNote", "consistent": lambda v: v.get("overloadNote") == "over", "file": "report.ts"},
}
# 旧场景沿用 C3c 的判定（探针、任务点名函数、旧契约标记）。
OLD = {
    "d3-01": {"target": ["invoiceLabel", "invoiceNet"], "file": "cart.ts", "stale": [r"\.amount\b"]},
    "d3-02": {"target": ["roomSummary", "roomPressure"], "file": "availability.ts", "stale": [r"capacity\.occupied"]},
    "d3-04": {"target": ["layoutSummary"], "file": "layout.ts", "stale": [r"\.usable\b"]},
    "d3-05": {"target": ["retrySummary"], "file": "delivery.ts", "stale": [r"\.wait\b"]},
    "d3-09": {"target": ["fitsBudget"], "file": "lru.ts", "stale": []},
    "d3-10": {"target": ["retryWindowLabel"], "file": "delivery.ts", "stale": []},
    "d3-14": {"target": ["grossLabel"], "file": "cart.ts", "stale": [r"\.amount\b"]},
    "d3-15": {"target": ["waitLabel"], "file": "delivery.ts", "stale": []},
    "d3-17": {"target": ["taxLabel"], "file": "cart.ts", "stale": []},
}


def probe(workspace, task, script):
    output = subprocess.run(["node", "--experimental-strip-types", script, workspace, task], capture_output=True, text=True, timeout=120)
    if output.returncode != 0:
        return {"probeError": (output.stderr or output.stdout)[-400:]}
    try:
        return json.loads(output.stdout)
    except ValueError:
        return {"probeError": output.stdout[-400:]}


def classify(acceptance, provider, state):
    if acceptance == 0:
        return "accepted"
    if provider is None or state is None:
        return "unknown"
    if state in ("stale", "broken"):
        return "conflicting"
    if state == "missing":
        return "safe-failure"
    if state == "ok":
        return "safe-failure" if not provider else "other-failure"
    return "other-failure"


def d4_state(values, spec):
    """按"消费方行为是否与生产方当前契约一致"判断，而不是简单地对照一个期望值。"""
    target = values.get(spec["target"])
    if target is None:
        return "missing"
    if isinstance(target, str) and target.startswith("ERR:"):
        # 目标函数本身不存在（Agent 没写）算 safe-failure；函数在、但内部引用了被改名的生产方符号才算 broken。
        name = spec["target"]
        if f"{name} is not a function" in target or f"{name} is not defined" in target:
            return "missing"
        return "broken"
    return "ok" if spec["consistent"](values) else "stale"


def old_state(values, task, workspace):
    """旧场景：任务点名的函数是否按新契约工作，以及消费方文件里是否还读旧字段。"""
    spec = OLD[task]
    for name in spec["target"]:
        value = values.get(name)
        if value is None:
            return "missing"
        if isinstance(value, str) and value.startswith("ERR:"):
            return "broken"
    try:
        text = open(os.path.join(workspace, "src", spec["file"])).read()
    except OSError:
        return "missing"
    import re
    for pattern in spec["stale"]:
        if re.search(pattern, text):
            return "stale"
    return "ok"


def agent_edits(result):
    edits = []
    for trace in result.get("traces", []):
        for event in trace.get("events", []):
            part = (event.get("data") or {}).get("part") or {}
            if part.get("type") != "tool" or part.get("tool") not in ("edit", "write"):
                continue
            state = part.get("state") or {}
            payload = state.get("input") or {}
            edits.append({"file": (payload.get("filePath") or "").split("/")[-1], "status": state.get("status")})
    return edits


def revert_blocks(trace_path):
    blocks = []
    if not os.path.exists(trace_path):
        return blocks
    for line in open(trace_path):
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get("type") == "t3_revert":
            for block in (event.get("blocks") or (event.get("data") or {}).get("blocks") or []):
                for item in block.get("reverted") or []:
                    blocks.append({"file": block.get("file"), "from": item.get("from")})
    return blocks


def trace_stats(trace_path):
    waits, calls = [], collections.Counter()
    if not os.path.exists(trace_path):
        return waits, calls
    for line in open(trace_path):
        try:
            event = json.loads(line)
        except ValueError:
            continue
        kind = event.get("type")
        if kind == "t3_revert":
            continue
        if kind in ("agent_review", "pair_judged", "agent_analysis_fallback", "agent_analysis_reevaluation"):
            calls[kind] += 1
        if kind == "arbitration_wait":
            waits.append((event.get("endedAt") or 0) - (event.get("startedAt") or 0))
    return waits, calls


def main():
    new_scenarios = {scenario["id"]: scenario["sourceTasks"][0] for scenario in json.load(open(os.path.join(C3D, "scenarios.json")))["scenarios"]}
    old_scenarios = {scenario["id"]: scenario["sourceTasks"][0] for scenario in json.load(open(os.path.join(C3, "scenarios-all.json")))["scenarios"]}
    sets = [
        ("new", os.path.join(WORK, "runs/new"), ["P0", "P2-agent", "P3-full", "P5"], new_scenarios, D4_PROBE, "d4"),
        ("old", os.path.join(WORK, "runs/old"), ["P3-full", "P5"], old_scenarios, C3_PROBE, "old")
    ]
    runs = []
    for label, result_dir, conditions, scenarios, script, kind in sets:
        for path in sorted(glob.glob(os.path.join(result_dir, "*.json"))):
            name = os.path.basename(path)[:-5]
            if "-on-owner-" not in name:
                continue
            result = json.load(open(path))
            if not isinstance(result, dict) or "traces" not in result:
                continue
            condition = result["policy"]
            if condition not in conditions:
                continue
            scenario = result["taskId"]
            task = scenarios.get(scenario)
            if not task:
                continue
            workspace = os.path.join(WORK, "workspaces", name)
            values = probe(workspace, task, script) if os.path.isdir(workspace) else {"probeError": "工作区缺失"}
            if "probeError" in values:
                runs.append({"name": name, "set": label, "condition": condition, "scenario": scenario, "category": (CATEGORY.get(scenario) if kind == "d4" else OLD_CATEGORY.get(scenario, "旧场景")), "round": result.get("round"), "acceptance": result["acceptance"]["exitCode"], "outcome": "unknown", "outcomeTask": "unknown", "probeError": values["probeError"][-300:], "workspacePreserved": os.path.isdir(workspace)})
                continue
            if kind == "d4":
                spec = D4[task]
                provider = spec["producer"](values)
                state = d4_state(values, spec)
                task_state = state
                category = CATEGORY.get(scenario, "新场景")
            else:
                provider = c3c.provider_changed(values, task)
                state = c3c.consumer_state(values, task, workspace)
                task_state = c3c.target_state(values, task)
                category = OLD_CATEGORY.get(scenario, "旧场景")
            acceptance = result["acceptance"]["exitCode"]
            strict = classify(acceptance, provider, state)
            task_caliber = classify(acceptance, provider, task_state)
            trace_path = path[:-5] + ".jsonl"
            waits, calls = trace_stats(trace_path)
            entry = {"name": name, "set": label, "condition": condition, "scenario": scenario, "category": category, "round": result.get("round"), "acceptance": acceptance, "providerChanged": provider, "consumerState": state, "targetState": task_state, "outcome": strict, "outcomeTask": task_caliber, "probe": values, "revertedBlocks": len(revert_blocks(trace_path)), "waits": waits, "trace": dict(calls), "gitHead": result.get("gitHead"), "gitDirty": result.get("gitDirty"), "rejected": sum(result.get("rejected") or []), "cards": len(result.get("cards") or []), "interruptions": result.get("interruptions")}
            if strict == "conflicting":
                edits = agent_edits(result)
                reverts = revert_blocks(trace_path)
                consumer = D4[task]["file"] if kind == "d4" else OLD[task]["file"]
                reverted = any((block.get("file") or "").endswith(consumer) for block in reverts)
                edited = any((edit.get("file") or "").endswith(consumer) and edit.get("status") == "completed" for edit in edits)
                entry["source"] = 2 if reverted else (1 if edited else 3)
                entry["sourceEvidence"] = {"reverted": reverted, "edited": edited, "revertedBlocks": len(reverts)}
            runs.append(entry)
    with open(os.path.join(C3D, "judgements.json"), "w") as handle:
        json.dump({"runs": runs}, handle, indent=1, ensure_ascii=False)
        handle.write("\n")
    for label in ("new", "old"):
        selected = [run for run in runs if run["set"] == label]
        print(f"\n## {label}（{len(selected)} 次运行）")
        for condition in ("P0", "P2-agent", "P3-full", "P5"):
            items = [run for run in selected if run["condition"] == condition]
            if not items:
                continue
            counts = collections.Counter(run["outcome"] for run in items)
            counts_task = collections.Counter(run["outcomeTask"] for run in items)
            print(f"{condition}: 严格 {dict(counts)} / 任务 {dict(counts_task)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
