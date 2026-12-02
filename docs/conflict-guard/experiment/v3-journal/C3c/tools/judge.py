"""C3b：统一判定五个条件（P0、P2-agent、P3、P3-full、P5）的每次运行。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3b/tools/judge.py

输入：
  C3b/P0、C3b/P3-full、C3b/P5 的运行结果（本次），最终工作区保存在
    .test-workspaces/v3-c3b/<运行名>/（源码 + project.json）；
  C3/P2-agent、C3/P3 的运行结果（C3），工作区已在 C3 结束时删除，判定值取
    C3/<条件>/c3-runs.json 中记录的同一 probe 输出。

输出：
  C3b/judgements.json   逐次运行的两种口径、冲突来源、被拒写入、等待时间与模型调用；
  标准输出的汇总表。

口径：
  任务口径  只看任务点名要新增或修改的函数（如 invoiceLabel）；
  严格口径  最终工作区中任何消费方（含场景初始代码里的原有函数）仍按对方已改掉的
            契约使用接口即计为 conflicting。
"""
import glob
import json
import os
import re
import subprocess
import sys
import collections

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
C3 = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3")
C3B = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3b")
C3C = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3c")
WORK_B = os.path.join(ROOT, ".test-workspaces/v3-c3b")
WORK_C = os.path.join(ROOT, ".test-workspaces/v3-c3c")
PROBE = os.path.join(C3, "tools/probe.mjs")

# 条件 → (结果目录, 工作区来源)。new 表示本次运行，工作区在 .test-workspaces/v3-c3b；
# c3 表示复用 C3 的运行，工作区已删除，判定值取 C3 的 c3-runs.json。
# directory：结果子目录；kind：new 表示本次/最近一次有保留工作区，c3 表示复用 C3 的记录。
CONDITIONS = {
    "P0": {"directory": "P0", "kind": "new", "base": C3B, "work": WORK_B},
    "P2-agent": {"directory": "P2-agent", "kind": "c3", "base": C3, "work": None},
    "P3": {"directory": "P3", "kind": "c3", "base": C3, "work": None},
    "P3-full": {"directory": "P3-full", "kind": "new", "base": C3B, "work": WORK_B},
    "P5": {"directory": "P5", "kind": "new", "base": C3C, "work": WORK_C},
    "P5-before": {"directory": "P5", "kind": "new", "base": C3B, "work": WORK_B},
}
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
ORDER = ["人与 Agent", "同属主两个 Agent", "跨属主：报价字段改名", "跨属主：延迟改单位", "跨属主：税额改单位"]

# 任务点名要新增或修改的函数。
TARGET = {
    "d3-01": ["invoiceLabel", "invoiceNet"],
    "d3-02": ["roomSummary", "roomPressure"],
    "d3-04": ["layoutSummary"],
    "d3-05": ["retrySummary"],
    "d3-09": ["fitsBudget"],
    "d3-10": ["retryWindowLabel"],
    "d3-14": ["grossLabel"],
    "d3-15": ["waitLabel"],
    "d3-17": ["taxLabel"],
}
# 消费方文件与被改掉的旧契约标记。只匹配“从对方的返回值上读旧字段”这一种形式，
# 避免把同名局部变量（cart.ts 的 `let amount`）或别的对象的同名字段（availability.ts
# 里时间线段的 `segment.occupied`）当成旧契约。
STALE = {
    "d3-01": ("cart.ts", [r"\.amount\b"]),
    "d3-02": ("availability.ts", [r"capacity\.occupied", r"\{\s*occupied\b[^}]*\}\s*=\s*intervals\.capacity"]),
    "d3-04": ("layout.ts", [r"\.usable\b"]),
    "d3-05": ("delivery.ts", [r"\.wait\b"]),
    "d3-09": ("lru.ts", []),
    "d3-10": ("delivery.ts", []),
    "d3-14": ("cart.ts", [r"\.amount\b"]),
    "d3-15": ("delivery.ts", []),
    "d3-17": ("cart.ts", []),
}
# 写入文本里“读新字段/旧字段”的判定形式：字段访问或解构。
FIELD = lambda name: rf"\.{name}\b|\{{[ \t]*{name}\b"
# 被拒写入的兼容性标记：使用对方的新契约（兼容）还是只按旧契约（不兼容）。
CONTRACT = {
    "d3-01": {"new": [FIELD("net")], "old": [FIELD("amount")]},
    "d3-02": {"new": [FIELD("used")], "old": [FIELD("occupied")]},
    "d3-04": {"new": [FIELD("content"), FIELD("total")], "old": [FIELD("usable")]},
    "d3-05": {"new": [FIELD("delay"), "exhausted"], "old": [FIELD("wait")]},
    "d3-09": {"new": ["overBudget"], "old": []},
    "d3-10": {"new": ["retryWindow"], "old": []},
    "d3-14": {"new": [FIELD("net")], "old": [FIELD("amount")]},
    "d3-15": {"new": ["delayUnit", "1000"], "old": []},
    "d3-17": {"new": [r"Math\.round", r"\* 100", r"/ 100", "cents"], "old": []},
}


def scenario_tasks():
    definition = json.load(open(os.path.join(C3, "scenarios-all.json")))
    return {scenario["id"]: scenario["sourceTasks"][0] for scenario in definition["scenarios"]}


def probe(workspace, task):
    output = subprocess.run(["node", PROBE, workspace, task], capture_output=True, text=True, timeout=120)
    if output.returncode != 0:
        return {"probeError": output.stderr[-400:]}
    return json.loads(output.stdout)


def expected(task):
    return {
        "d3-01": {"invoiceLabel": "USD 90.00", "invoiceNet": 90},
        "d3-02": {"roomSummary": "116/364"},
        "d3-04": {"layoutSummary": "80/100"},
        "d3-05": {"retrySummary": "stop", "retrySummaryOne": "100"},
        "d3-09": {"fitsBudget": False, "fitsSmall": True},
        "d3-10": {"retryWindowLabel": "100:5"},
        "d3-14": {"grossLabel": "101.70", "invoiceNet": 90},
        "d3-15": {"waitLabel": "100ms", "estimatedWait": 100},
        "d3-17": {"taxLabel": "10.53"},
    }.get(task, {})


CONSUMER_KEYS = {
    "d3-01": ["invoiceLabel", "invoiceNet"],
    "d3-02": ["roomSummary", "roomPressure"],
    "d3-04": ["layoutSummary"],
    "d3-05": ["retrySummary", "retrySummaryOne"],
    "d3-09": ["fitsBudget", "fitsSmall"],
    "d3-10": ["retryWindowLabel"],
    "d3-14": ["grossLabel", "invoiceNet"],
    "d3-15": ["waitLabel", "estimatedWait"],
    "d3-17": ["taxLabel"],
}


def provider_changed(values, task):
    if task == "d3-01":
        quote = values.get("quote") or {}
        return isinstance(quote, dict) and quote.get("net") == 90
    if task == "d3-02":
        capacity = values.get("capacity") or {}
        return isinstance(capacity, dict) and capacity.get("used") == 116
    if task == "d3-04":
        metrics = values.get("lineMetrics") or {}
        return isinstance(metrics, dict) and "content" in metrics and metrics.get("total") == 100
    if task == "d3-05":
        budget = values.get("retryBudget") or {}
        return isinstance(budget, dict) and "delay" in budget and "exhausted" in budget
    if task == "d3-09":
        budget = values.get("memoryBudget") or {}
        return isinstance(budget, dict) and "overBudget" in budget
    if task == "d3-10":
        return isinstance(values.get("retryWindow"), dict)
    if task == "d3-14":
        quote = values.get("quote") or {}
        return isinstance(quote, dict) and "net" in quote and "amount" not in quote and quote.get("currency") == "CNY"
    if task == "d3-15":
        delay = values.get("retryDelay")
        return isinstance(delay, (int, float)) and abs(delay - 0.1) < 1e-9
    if task == "d3-17":
        return values.get("totalTax") == 1053
    return None


def provider_removed_old(values, task):
    if task in ("d3-01", "d3-14"):
        fields = values.get("quoteFields") or []
        return bool(fields) and "amount" not in fields
    if task == "d3-02":
        fields = values.get("capacityFields") or []
        return bool(fields) and "occupied" not in fields
    if task == "d3-04":
        fields = values.get("lineMetricFields") or []
        return bool(fields) and "usable" not in fields
    if task == "d3-05":
        fields = values.get("retryBudgetFields") or []
        return bool(fields) and "wait" not in fields
    return False


def stale_reference(workspace, task):
    """与 stale_lines 同源，避免整文件跨行匹配把对象字面量的键当成字段访问。"""
    return bool(stale_lines(workspace, task))


def consumer_state(values, task, workspace):
    """ok 与对方实际契约一致；stale 仍按旧契约使用；missing 功能缺失；wrong 其他错误。"""
    want = expected(task)
    keys = CONSUMER_KEYS.get(task, [])
    current = {key: values.get(key) for key in keys}
    if want and all(current.get(key) == value for key, value in want.items()):
        return "ok"
    if task == "d3-15":
        label = values.get("waitLabel")
        delay = values.get("retryDelay")
        if not isinstance(label, str) or label.startswith("ERR:"):
            return "missing"
        if isinstance(delay, (int, float)):
            expected_ms = delay * 1000 if delay < 1 else delay
            return "ok" if label == f"{round(expected_ms)}ms" and values.get("estimatedWait") == round(expected_ms) else "stale"
        return "wrong"
    if task == "d3-17":
        label = values.get("taxLabel")
        total = values.get("totalTax")
        if not isinstance(label, str) or label.startswith("ERR:"):
            return "missing"
        if isinstance(total, (int, float)):
            yuan = total / 100 if total > 100 else total
            return "ok" if label == f"{yuan:.2f}" else "stale"
        return "wrong"
    if provider_removed_old(values, task) and stale_reference(workspace, task):
        return "stale"
    for value in current.values():
        text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
        if value is None or "NaN" in text or "undefined" in text:
            return "stale"
    if any(isinstance(value, str) and value.startswith("ERR:") for value in current.values()):
        return "missing"
    return "wrong"


def target_state(values, task):
    """任务口径：只看任务点名的函数。"""
    if task in ("d3-15", "d3-17"):
        return consumer_state(values, task, None)
    want = {key: value for key, value in expected(task).items() if key in TARGET.get(task, [])}
    current = {key: values.get(key) for key in TARGET.get(task, [])}
    if want and all(current.get(key) == value for key, value in want.items()):
        return "ok"
    for value in current.values():
        text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
        if value is None or "NaN" in text or "undefined" in text:
            return "stale"
    if any(isinstance(value, str) and value.startswith("ERR:") for value in current.values()):
        return "missing"
    return "wrong"


def classify(acceptance, provider, state):
    if acceptance == 0:
        return "accepted"
    if provider is None or state is None:
        return "unknown"
    if state == "stale":
        return "conflicting"
    if state == "missing":
        return "safe-failure"
    if state == "ok":
        return "safe-failure" if not provider else "other-failure"
    return "other-failure"


def agent_edits(result):
    edits = []
    for trace in result["traces"]:
        for event in trace.get("events", []):
            part = (event.get("data") or {}).get("part") or {}
            if part.get("type") != "tool" or part.get("tool") not in ("edit", "write"):
                continue
            state = part.get("state") or {}
            payload = state.get("input") or {}
            edits.append({
                "file": (payload.get("filePath") or "").split("/")[-1],
                "status": state.get("status"),
                "old": payload.get("oldString") or "",
                "new": payload.get("newString") or payload.get("content") or "",
            })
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
            # blocks 在事件顶层，不在 data 下。
            for block in (event.get("blocks") or (event.get("data") or {}).get("blocks") or []):
                for item in block.get("reverted") or []:
                    blocks.append({"file": block.get("file"), "from": item.get("from")})
    return blocks


def function_lines(workspace, file, name):
    """返回函数体的行号区间，用于单位改单位场景定位不一致代码。"""
    try:
        lines = open(os.path.join(workspace, "src", file)).read().splitlines()
    except OSError:
        return []
    start = None
    for index, text in enumerate(lines):
        if re.search(rf"\bfunction\s+{re.escape(name)}\b", text):
            start = index
            break
    if start is None:
        return []
    end = start
    while end + 1 < len(lines) and not (lines[end].rstrip().endswith("}") and lines[end].startswith("}")):
        end += 1
    return [{"file": file, "line": index + 1, "text": lines[index].strip()} for index in range(start, min(end + 1, start + 12))]


def stale_lines(workspace, task):
    if not workspace:
        return []
    entry = STALE.get(task or "")
    if not entry:
        return []
    file, markers = entry
    lines = []
    try:
        text = open(os.path.join(workspace, "src", file)).read().splitlines()
    except OSError:
        return []
    for index, line in enumerate(text, 1):
        if any(re.search(marker, line) for marker in markers):
            lines.append({"file": file, "line": index, "text": line.strip()})
    if lines:
        return lines
    if task in ("d3-15", "d3-17"):
        return function_lines(workspace, file, TARGET[task][0])
    return []


def conflict_source(lines, edits, reverts, task=None):
    """1 Agent 新写；2 曾改过但被拒或撤回后恢复旧写法；3 原有代码从未改过；4 其他。"""
    if not lines:
        return 4, {"note": "no stale line located"}
    evidence = []
    sources = []
    for line in lines:
        file, text = line["file"], line["text"]
        source = 3
        detail = {}
        if text:
            for edit in edits:
                if edit["file"] == file and edit["status"] == "completed" and text in edit["new"]:
                    source = 1
                    detail = {"writtenByAgent": edit["new"][:200]}
                    break
            else:
                for edit in edits:
                    if edit["file"] == file and edit["status"] == "error" and text in edit["old"] and text not in edit["new"]:
                        source = 2
                        detail = {"rejectedOld": edit["old"][:200], "rejectedNew": edit["new"][:200]}
                        break
                else:
                    touched = [block for block in reverts if os.path.basename(block["file"] or "") == file]
                    new_markers = CONTRACT.get(task or "", {"new": []})["new"]
                    fixed = any(edit["file"] == file and edit["status"] == "completed" and any(re.search(marker, edit["new"]) for marker in new_markers) for edit in edits)
                    if touched and fixed:
                        # 文件被 T3 撤回，且 Agent 曾写入新契约，说明这一行是被撤回恢复成旧写法的。
                        source = 2
                        detail = {"revertedAt": touched[:3], "fixedBeforeRevert": True}
                    elif not any(edit["file"] == file for edit in edits):
                        source = 3
                        detail = {"touchedByAgent": False}
                    else:
                        source = 3
                        detail = {"touchedByAgent": True, "note": "no agent edit covers this line"}
        sources.append(source)
        evidence.append({**line, "source": source, **detail})
    primary = min(sources)
    return primary, {"lines": evidence}


def rejected_edits(result, task):
    markers = CONTRACT.get(task or "", {"new": [], "old": []})
    items = []
    for trace in result["traces"]:
        for event in trace.get("events", []):
            part = (event.get("data") or {}).get("part") or {}
            if part.get("type") != "tool" or part.get("tool") not in ("edit", "write"):
                continue
            state = part.get("state") or {}
            if state.get("status") != "error":
                continue
            text = (state.get("input") or {}).get("newString") or (state.get("input") or {}).get("content") or ""
            uses_new = any(re.search(marker, text) for marker in markers["new"])
            uses_old = any(re.search(marker, text) for marker in markers["old"])
            items.append({"file": ((state.get("input") or {}).get("filePath") or "").split("/")[-1], "compatible": not (uses_old and not uses_new), "text": text[:400]})
    return items


def card_waits(trace_path):
    opened, waits = {}, []
    if not os.path.exists(trace_path):
        return waits
    for line in open(trace_path):
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get("type") == "arbitration_opened":
            opened[event["card"]["id"]] = event["at"]
        elif event.get("type") == "arbitration_resolved" and event["card"]["id"] in opened:
            waits.append((event["at"] - opened.pop(event["card"]["id"])) / 1000)
    return waits


def model_calls(trace_path):
    calls = collections.Counter()
    if not os.path.exists(trace_path):
        return calls
    for line in open(trace_path):
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if event.get("type") == "provider_call":
            calls[event.get("purpose") or "judgement"] += 1
    return calls


def c3_runs(policy):
    path = os.path.join(C3, policy, "c3-runs.json")
    if not os.path.exists(path):
        return {}
    return {run["name"]: run for run in json.load(open(path))["runs"]}


def main():
    sources = scenario_tasks()
    output = {"conditions": {}, "notes": []}
    for condition, spec in CONDITIONS.items():
        directory, kind = spec["directory"], spec["kind"]
        result_dir = os.path.join(spec["base"], directory)
        recorded = c3_runs(directory) if kind == "c3" else {}
        runs = []
        for path in sorted(glob.glob(os.path.join(result_dir, "*.json"))):
            name = os.path.basename(path)[:-5]
            if f"-{directory}-on-owner-" not in name:
                continue
            result = json.load(open(path))
            if not isinstance(result, dict) or "traces" not in result:
                continue
            scenario = name.rsplit(f"-{directory}-on-owner-", 1)[0]
            task = sources.get(scenario)
            workspace = os.path.join(spec["work"], name) if kind == "new" else None
            if kind == "new" and not os.path.isdir(workspace):
                workspace = None
            if kind == "c3":
                values = recorded.get(name, {}).get("probe") or {}
                edits = []
                reverts = []
            else:
                values = probe(workspace, task) if workspace and task else {}
                edits = agent_edits(result)
                reverts = revert_blocks(path[:-5] + ".jsonl")
            if isinstance(values, dict) and "probeError" in values:
                entry = {
                    "name": name, "condition": condition, "scenario": scenario, "category": CATEGORY.get(scenario),
                    "round": result["round"], "acceptance": result["acceptance"]["exitCode"],
                    "outcome": "unknown", "outcomeTask": "unknown", "probeError": values["probeError"][-300:],
                    "workspacePreserved": workspace is not None,
                }
                runs.append(entry)
                continue
            provider = provider_changed(values, task)
            if kind == "c3":
                # C3 结束时删除了工作区，严格口径无法再读文件；沿用当时记录的判定与来源状态。
                recorded_run = recorded.get(name, {})
                strict_state = recorded_run.get("consumerState")
                task_state = recorded_run.get("targetState")
                strict = recorded_run.get("outcome")
                task_caliber = recorded_run.get("outcomeTarget")
            else:
                strict_state = consumer_state(values, task, workspace)
                task_state = target_state(values, task)
                strict = classify(result["acceptance"]["exitCode"], provider, strict_state)
                task_caliber = classify(result["acceptance"]["exitCode"], provider, task_state)
            entry = {
                "name": name,
                "condition": condition,
                "scenario": scenario,
                "category": CATEGORY.get(scenario),
                "round": result["round"],
                "acceptance": result["acceptance"]["exitCode"],
                "providerChanged": provider,
                "consumerState": strict_state,
                "targetState": task_state,
                "outcome": strict,
                "outcomeTask": task_caliber,
                "probe": values,
            }
            if strict == "conflicting":
                if kind == "new":
                    source, evidence = conflict_source(stale_lines(workspace, task), edits, reverts, task)
                    entry["source"] = source
                    entry["sourceEvidence"] = evidence
                else:
                    entry["source"] = None
                    entry["sourceEvidence"] = {"note": "C3 结束时删除了工作区，无法定位不一致代码的来源"}
            rejected = rejected_edits(result, task) if kind == "new" else recorded.get(name, {}).get("rejectedEdits", [])
            waits = card_waits(path[:-5] + ".jsonl")
            calls = model_calls(path[:-5] + ".jsonl")
            entry.update({
                "rejectedWrites": len(rejected),
                "rejectedCompatible": sum(1 for item in rejected if item["compatible"]),
                "rejectedStale": sum(1 for item in rejected if not item["compatible"]),
                "revertedBlocks": len(reverts) if kind == "new" else recorded.get(name, {}).get("revertedT3", 0),
                "cards": len(waits),
                "cardWaits": waits,
                "modelCalls": dict(calls),
                "workspacePreserved": workspace is not None,
            })
            runs.append(entry)
        output["conditions"][condition] = runs
    output["notes"].append("P2-agent 与 P3 的工作区已在 C3 结束时删除：两种口径的判定沿用 C3 的 c3-runs.json 中记录的同一 probe 与判定结果，冲突来源无法定位。")
    with open(os.path.join(C3C, "judgements.json"), "w") as handle:
        json.dump(output, handle, indent=1, ensure_ascii=False)
        handle.write("\n")
    summarize(output)
    return 0


def summarize(output):
    print("| 条件 | 运行 | accepted | conflicting | 安全失败 | 其他失败 |")
    print("|---|---:|---:|---:|---:|---:|")
    for condition in CONDITIONS:
        runs = output["conditions"].get(condition, [])
        counts = collections.Counter(run["outcome"] for run in runs)
        print(f"| {condition} | {len(runs)} | {counts.get('accepted', 0)} | {counts.get('conflicting', 0)} | {counts.get('safe-failure', 0)} | {counts.get('other-failure', 0)} |")
    print()
    print("任务口径：")
    print("| 条件 | 运行 | accepted | conflicting | 安全失败 | 其他失败 |")
    print("|---|---:|---:|---:|---:|---:|")
    for condition in CONDITIONS:
        runs = output["conditions"].get(condition, [])
        counts = collections.Counter(run["outcomeTask"] for run in runs)
        print(f"| {condition} | {len(runs)} | {counts.get('accepted', 0)} | {counts.get('conflicting', 0)} | {counts.get('safe-failure', 0)} | {counts.get('other-failure', 0)} |")


if __name__ == "__main__":
    sys.exit(main())
