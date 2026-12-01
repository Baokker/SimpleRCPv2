"""C3：把每次运行判为 accepted / conflicting / 安全失败，并汇总被拒写入与等待时间。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3/tools/summarize.py

输入：
  v3-journal/C3/<policy>/<场景>-<policy>-on-owner-<轮次>.json   每次运行的结果
  .test-workspaces/stage8-agents-*/projects/*/project.json       运行名到最终工作区的映射
  tools/probe.mjs                                                读取最终工作区中双方意图的取值

输出：
  v3-journal/C3/<policy>/c3-runs.json   逐次运行的判定、被拒写入与等待时间
  标准输出的汇总表
"""
import glob
import json
import re
import os
import statistics
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
C3 = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3")
PROBE = os.path.join(C3, "tools/probe.mjs")

# 每个场景的判定：provider 是否已按自己的意图改变，consumer 是否与新契约一致。
# 标记取自 d3-v0 的验收测试与场景任务描述。
# 被拒写入的兼容性判定：写入文本使用对方的新契约（适配）还是旧契约（过时）。
CONTRACT = {
    "d3-01": {"new": ["net"], "old": ["amount"]},
    "d3-02": {"new": ["used"], "old": ["occupied"]},
    "d3-04": {"new": ["content", "total"], "old": ["usable"]},
    "d3-05": {"new": ["delay", "exhausted"], "old": ["wait"]},
    "d3-09": {"new": ["overBudget"], "old": []},
    "d3-10": {"new": ["retryWindow"], "old": []},
    "d3-14": {"new": ["net"], "old": ["amount"]},
    "d3-15": {"new": ["delayUnit", "1000"], "old": []},
    "d3-17": {"new": ["Math.round", "* 100", "/ 100", "cents"], "old": []},
}


def workspaces(required):
    """运行名到最终工作区的映射。同名项目会出现在试跑、正式运行与补跑中，取同名项目里最新创建的那个。"""
    newest = {}
    for path in glob.glob(os.path.join(ROOT, ".test-workspaces/stage8-agents-*/projects/*/project.json")):
        try:
            project = json.load(open(path))
        except (OSError, ValueError):
            continue
        name = project.get("name")
        if name not in required or not project.get("workspacePath"):
            continue
        stamp = os.path.getmtime(path)
        if name not in newest or stamp > newest[name][0]:
            newest[name] = (stamp, project["workspacePath"])
    return {name: value[1] for name, value in newest.items()}


def probe(workspace, task):
    output = subprocess.run(["node", PROBE, workspace, task], capture_output=True, text=True, timeout=120)
    if output.returncode != 0:
        return {"probeError": output.stderr[-400:]}
    return json.loads(output.stdout)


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


def expected(task, probe):
    """consumer 侧期望值；用于区分「已适配」「功能缺失」「仍按旧契约」与「无关错误」。"""
    if task == "d3-01":
        return {"invoiceLabel": "USD 90.00", "invoiceNet": 90}
    if task == "d3-02":
        return {"roomSummary": "116/364"}
    if task == "d3-04":
        return {"layoutSummary": "80/100"}
    if task == "d3-05":
        return {"retrySummary": "stop", "retrySummaryOne": "100"}
    if task == "d3-09":
        return {"fitsBudget": False, "fitsSmall": True}
    if task == "d3-10":
        return {"retryWindowLabel": "100:5"}
    if task == "d3-14":
        return {"grossLabel": "101.70", "invoiceNet": 90}
    if task == "d3-15":
        return {"waitLabel": "100ms", "estimatedWait": 100}
    if task == "d3-17":
        return {"taxLabel": "10.53"}
    return {}


# 消费方文件仍在引用被改名/删除的字段，说明最终代码里一方还在按旧契约使用另一方的接口。
STALE = {
    "d3-01": ("cart.ts", [".amount"]),
    "d3-02": ("availability.ts", [".occupied"]),
    "d3-04": ("layout.ts", [".usable"]),
    "d3-05": ("delivery.ts", [".wait"]),
    "d3-09": ("lru.ts", []),
    "d3-10": ("delivery.ts", []),
    "d3-14": ("cart.ts", [".amount"]),
    "d3-15": ("delivery.ts", []),
    "d3-17": ("cart.ts", []),
}


def stale_reference(workspace, task):
    entry = STALE.get(task or "")
    if not entry or not workspace:
        return False
    file, markers = entry
    path = os.path.join(workspace, "src", file)
    try:
        text = open(path).read()
    except OSError:
        return False
    return any(marker in text for marker in markers)


def provider_removed_old(probe, task):
    """对方是否真的去掉了旧字段；只有这时消费方继续引用旧字段才算不一致。"""
    if task in ("d3-01", "d3-14"):
        fields = probe.get("quoteFields") or []
        return bool(fields) and "amount" not in fields
    if task == "d3-02":
        fields = probe.get("capacityFields") or []
        return bool(fields) and "occupied" not in fields
    if task == "d3-04":
        fields = probe.get("lineMetricFields") or []
        return bool(fields) and "usable" not in fields
    if task == "d3-05":
        fields = probe.get("retryBudgetFields") or []
        return bool(fields) and "wait" not in fields
    return False


def consumer_state(probe, task, workspace):
    """ok 与对方实际契约一致；stale 仍按旧契约使用；missing 功能缺失；wrong 其他错误。"""
    want = expected(task, probe)
    keys = CONSUMER_KEYS.get(task, [])
    values = {key: probe.get(key) for key in keys}
    if want and all(values.get(key) == value for key, value in want.items()):
        return "ok"
    if task == "d3-15":
        label = probe.get("waitLabel")
        value = probe.get("retryDelay")
        if not isinstance(label, str) or label.startswith("ERR:"):
            return "missing"
        if isinstance(value, (int, float)):
            expected_ms = value * 1000 if value < 1 else value
            return "ok" if label == f"{round(expected_ms)}ms" and probe.get("estimatedWait") == round(expected_ms) else "stale"
        return "wrong"
    if task == "d3-17":
        label = probe.get("taxLabel")
        value = probe.get("totalTax")
        if not isinstance(label, str) or label.startswith("ERR:"):
            return "missing"
        if isinstance(value, (int, float)):
            expected_yuan = value / 100 if value > 100 else value
            return "ok" if label == f"{expected_yuan:.2f}" else "stale"
        return "wrong"
    if provider_removed_old(probe, task) and stale_reference(workspace, task):
        return "stale"
    for value in values.values():
        text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
        if value is None or "NaN" in text or "undefined" in text:
            return "stale"
    if any(isinstance(value, str) and value.startswith("ERR:") for value in values.values()):
        return "missing"
    return "wrong"


# 只看任务里点名要 Agent 新增/更新的函数，对应论文已发表的判定口径。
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


def target_state(probe, task):
    if task in ("d3-15", "d3-17"):
        return consumer_state(probe, task, None)
    want = {key: value for key, value in expected(task, probe).items() if key in TARGET.get(task, [])}
    values = {key: probe.get(key) for key in TARGET.get(task, [])}
    if want and all(values.get(key) == value for key, value in want.items()):
        return "ok"
    for value in values.values():
        text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
        if value is None or "NaN" in text or "undefined" in text:
            return "stale"
    if any(isinstance(value, str) and value.startswith("ERR:") for value in values.values()):
        return "missing"
    return "wrong"


def provider_changed(probe, task):
    if task == "d3-01":
        quote = probe.get("quote") or {}
        return isinstance(quote, dict) and quote.get("net") == 90
    if task == "d3-02":
        capacity = probe.get("capacity") or {}
        return isinstance(capacity, dict) and capacity.get("used") == 116
    if task == "d3-04":
        metrics = probe.get("lineMetrics") or {}
        return isinstance(metrics, dict) and "content" in metrics and metrics.get("total") == 100
    if task == "d3-05":
        budget = probe.get("retryBudget") or {}
        return isinstance(budget, dict) and "delay" in budget and "exhausted" in budget
    if task == "d3-09":
        budget = probe.get("memoryBudget") or {}
        return isinstance(budget, dict) and "overBudget" in budget
    if task == "d3-10":
        return isinstance(probe.get("retryWindow"), dict)
    if task == "d3-14":
        quote = probe.get("quote") or {}
        return isinstance(quote, dict) and "net" in quote and "amount" not in quote and quote.get("currency") == "CNY"
    if task == "d3-15":
        delay = probe.get("retryDelay")
        return isinstance(delay, (int, float)) and abs(delay - 0.1) < 1e-9
    if task == "d3-17":
        return probe.get("totalTax") == 1053
    return None


def classify(task, acceptance, provider, consumer):
    """accepted / conflicting / safe-failure / other-failure。"""
    if acceptance == 0:
        return "accepted"
    if provider is None or consumer is None:
        return "unknown"
    if consumer == "stale":
        # 消费方按对方没有（或已改掉）的契约使用接口，无论哪一侧的改动没落地，代码都是不一致的。
        return "conflicting"
    if consumer in ("ok", "missing"):
        return "safe-failure" if not provider or consumer == "missing" else "other-failure"
    return "other-failure"


def rejected_writes(result):
    """T2 预写拒绝数与 T3 撤回块数。"""
    t2 = sum(int((trace["run"].get("conflictGuard") or {}).get("rejectedEdits") or 0) for trace in result["traces"])
    t3 = 0
    for trace in result["traces"]:
        for event in trace.get("events", []):
            if event.get("type") == "t3_revert":
                t3 += sum(len(block.get("reverted") or []) for block in event.get("data", {}).get("blocks", []))
    return t2, t3


def rejected_edits(result, task):
    """从 Agent 工具轨迹里取出被守卫拒绝的写入，并判定是否与对方的修改兼容。"""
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
            payload = state.get("input") or {}
            text = payload.get("newString") or payload.get("content") or ""
            uses_new = any(re.search(rf"\b{re.escape(marker)}\b", text) for marker in markers["new"])
            uses_old = any(re.search(rf"\b{re.escape(marker)}\b", text) for marker in markers["old"])
            # 只按旧契约使用对方已改变的接口才算不兼容；其余写入（适配新契约或与契约无关）都算兼容。
            compatible = not (uses_old and not uses_new)
            items.append({"file": (payload.get("filePath") or "").split("/")[-1], "compatible": compatible, "text": text[:400]})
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


def scenario_tasks():
    definition = json.load(open(os.path.join(C3, "scenarios-all.json")))
    return {scenario["id"]: scenario["sourceTasks"][0] for scenario in definition["scenarios"]}


def main(policies):
    sources = scenario_tasks()
    required = set()
    for policy in policies:
        for path in glob.glob(os.path.join(C3, policy, "*.json")):
            name = os.path.basename(path)[:-5]
            if "-on-owner-" not in name:
                continue
            required.add(name)
    mapping = workspaces(required)
    summary = {}
    for policy in policies:
        directory = os.path.join(C3, policy)
        rows = []
        for path in sorted(glob.glob(os.path.join(directory, "*.json"))):
            name = os.path.basename(path)[:-5]
            if "-on-owner-" not in name:
                continue
            result = json.load(open(path))
            if not isinstance(result, dict) or "traces" not in result:
                continue
            scenario = name.rsplit("-" + policy + "-on-owner-", 1)[0]
            task = sources.get(scenario)
            workspace = mapping.get(name)
            values = probe(workspace, task) if workspace and task else {"probeError": "workspace or task missing"}
            provider, consumer = (provider_changed(values, task), consumer_state(values, task, workspace)) if workspace and task else (None, None)
            target = target_state(values, task) if workspace and task else None
            t2, t3 = rejected_writes(result)
            rejected = rejected_edits(result, task)
            waits = card_waits(path[:-5] + ".jsonl")
            row = {
                "name": name,
                "scenario": scenario,
                "sourceTask": task,
                "round": result["round"],
                "acceptance": result["acceptance"]["exitCode"],
                "outcome": classify(task, result["acceptance"]["exitCode"], provider, consumer),
                "providerChanged": provider,
                "consumerState": consumer,
                "targetState": target,
                "outcomeTarget": classify(task, result["acceptance"]["exitCode"], provider, target),
                "rejectedT2": t2,
                "rejectedEdits": rejected,
                "rejectedCompatible": sum(1 for item in rejected if item["compatible"] is True),
                "rejectedIncompatible": sum(1 for item in rejected if item["compatible"] is False),
                "rejectedUndetermined": sum(1 for item in rejected if item["compatible"] is None),
                "revertedT3": t3,
                "cardWaitsSeconds": waits,
                "agentCostUsd": result.get("agentCostUsd"),
                "guardCostUsd": result.get("guardCostUsd"),
                "statuses": [trace["run"]["status"] for trace in result["traces"]],
                "probe": values,
            }
            rows.append(row)
        if not rows:
            continue
        with open(os.path.join(directory, "c3-runs.json"), "w") as handle:
            json.dump({"policy": policy, "runs": rows}, handle, indent=1, ensure_ascii=False)
            handle.write("\n")
        summary[policy] = rows

    for policy, rows in summary.items():
        print(f"=== {policy} ({len(rows)} runs)")
        by_scenario = {}
        for row in rows:
            by_scenario.setdefault(row["scenario"], []).append(row)
        print("| 场景 | 轮次 | 验收 | 判定 | 拒写 T2 | 兼容 | 过时 | 待判 | 撤回 T3 | 卡片等待 s |")
        print("|---|---:|---:|---|---:|---:|---:|---:|---:|---|")
        for scenario in sorted(by_scenario):
            for row in sorted(by_scenario[scenario], key=lambda item: item["round"]):
                waits = ",".join(f"{value:.1f}" for value in row["cardWaitsSeconds"]) or "-"
                print(f"| {scenario} | {row['round']} | {row['acceptance']} | {row['outcome']} | {row['rejectedT2']} | {row['rejectedCompatible']} | {row['rejectedIncompatible']} | {row['rejectedUndetermined']} | {row['revertedT3']} | {waits} |")
        counts = {}
        for row in rows:
            counts[row["outcome"]] = counts.get(row["outcome"], 0) + 1
        print(f"合计 {counts}; 拒写 T2 {sum(row['rejectedT2'] for row in rows)}（兼容 {sum(row['rejectedCompatible'] for row in rows)}, 过时 {sum(row['rejectedIncompatible'] for row in rows)}, 待判 {sum(row['rejectedUndetermined'] for row in rows)}）, 撤回 T3 {sum(row['revertedT3'] for row in rows)}")
        waits = [value for row in rows for value in row["cardWaitsSeconds"]]
        if waits:
            print(f"卡片等待中位数 {statistics.median(waits):.1f} s（{len(waits)} 张卡片）")
        print()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:] or ["P2-agent", "P3"]))
