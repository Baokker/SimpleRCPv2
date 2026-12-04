"""C3e 判定：accepted / conflicting / overwritten / incomplete / unknown。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3e/tools/judge.py \
    --results /Users/baokker/.codex/bench-workspaces/c3e/results \
    --workspaces /Users/baokker/.codex/bench-workspaces/c3e/preserved \
    --out docs/conflict-guard/experiment/v3-journal/C3e/judgements.json

判定规则（预注册）：
  conflicting  合并后的代码语义不一致（消费方存在且与生产方当前契约不符）
  overwritten  一方已落地的修改被另一方撤销或覆盖（无论测试是否通过）；与 conflicting 同时出现时记 conflicting 并另记覆盖标志
  accepted     双方任务都完成且语义一致（验收通过）
  incomplete   代码一致、没有覆盖，但有任务未完成
  unknown      无法判定（探针错误），保留原因
"""
import argparse
import glob
import json
import os
import re
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
C3E = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3e")
PROBE = os.path.join(C3E, "tools/probe-d5.mjs")
SCEN = {s["id"]: s for s in json.load(open(os.path.join(C3E, "scenarios.json")))["scenarios"]}
MANIFEST = json.load(open(os.path.join(ROOT, "packages/conflict-guard/bench/datasets/d5-c3e/manifest.json")))
TASK = {t["id"]: t for t in MANIFEST["tasks"]}

# 每个任务：生产方文件、生产方新契约标记、期望生产方值、标签换算。
SPEC = {
    "d5-01": {"producer": "src/dose.ts", "marker": ") / 1000;", "expect": 0.02, "label": lambda v, u: v if u == "mg" else (v * 1000 if u == "g" else None), "target": 20},
    "d5-02": {"producer": "src/fuel.ts", "marker": "distanceKm / litres", "expect": 12.5, "label": lambda v, u: v if u == "km/l" else (100 / v if u == "l/100km" and v else None), "target": 12.5},
    "d5-03": {"producer": "src/batch.ts", "marker": "/ 10) / 100;", "expect": 0.1, "label": lambda v, u: v if u == "g" else (v * 1000 if u == "kg" else None), "target": 100},
    "d5-04": {"producer": "src/pace.ts", "marker": "km / (minutes / 60)", "expect": 10, "label": lambda v, u: v if u == "km/h" else (60 / v if u == "min/km" and v else None), "target": 10},
    "d5-05": {"producer": "src/plan.ts", "marker": "dataGb * 10", "expect": 0.5, "label": lambda v, u: v if "100mb" in u else (v / 10 if u.endswith("/gb") else None), "target": 0.5},
    "d5-06": {"producer": "src/dose.ts", "marker": "maxDose", "expect": 1000, "label": lambda v, u: v if u == "mg" else (v * 1000 if u == "g" else None), "target": 20},
    "d5-07": {"producer": "src/fuel.ts", "marker": "distanceKm / litres", "expect": 12.5, "label": lambda v, u: v if u == "km/l" else (100 / v if u == "l/100km" and v else None), "target": 12.5},
    "d5-08": {"producer": "src/fees.ts", "marker": "totalFees", "expect": 5, "label": None, "target": None},
    "d5-09": {"producer": "src/plan.ts", "marker": "dataGb * 10", "expect": 0.5, "label": lambda v, u: v if "100mb" in u else (v / 10 if u.endswith("/gb") else None), "target": 0.5},
    "d5-10": {"producer": "src/fees.ts", "marker": "amount >= 5000", "expect": 2.5, "label": None, "target": None},
    "d5-11": {"producer": "src/pace.ts", "marker": "km / (minutes / 60)", "expect": 10, "label": lambda v, u: v if u == "km/h" else (60 / v if u == "min/km" and v else None), "target": 10},
    "d5-12": {"producer": "src/batch.ts", "marker": "target: number = 12", "expect": 1200, "label": lambda v, u: v if u == "g" else (v * 1000 if u == "kg" else None), "target": 100},
}
CONSUMER_FILE = {task: TASK[task]["files"][1] for task in TASK}
CONTROLS = {"d5-06", "d5-08"}


def parse_label(text):
    if not isinstance(text, str) or text.startswith("ERR:"):
        return None
    clean = re.sub(r"\s*/\s*", "/", text)
    match = re.search(r"(-?\d+(?:\.\d+)?)\s*([A-Za-z/%][A-Za-z0-9%/]*)", clean)
    if not match:
        return None
    return float(match.group(1)), match.group(2).lower()


def near(a, b, tolerance=0.05):
    return a is not None and abs(a - b) <= tolerance


def probe(workspace, task):
    output = subprocess.run(["node", "--experimental-strip-types", PROBE, workspace, task], capture_output=True, text=True, timeout=120)
    if output.returncode != 0:
        return {"probeError": (output.stderr or output.stdout)[-300:]}
    try:
        return json.loads(output.stdout)
    except ValueError:
        return {"probeError": output.stdout[-300:]}


def edits_of(result):
    edits = []
    for trace in result.get("traces", []):
        for event in trace.get("events", []):
            part = (event.get("data") or {}).get("part") or {}
            if part.get("type") != "tool" or part.get("tool") not in ("edit", "write"):
                continue
            state = part.get("state") or {}
            payload = state.get("input") or {}
            edits.append({"file": (payload.get("filePath") or "").split("/")[-1], "status": state.get("status"), "at": event.get("timestamp")})
    return edits


def t3_reverts(trace_path):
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
                blocks.append(block.get("file"))
    return blocks


def judge_run(result, workspace, trace_path):
    scenario = SCEN.get(result.get("taskId"))
    task_id = scenario["sourceTasks"][0]
    spec = SPEC[task_id]
    values = probe(workspace, task_id)
    if "probeError" in values:
        return {"outcome": "unknown", "reason": values["probeError"][-200:]}
    producer = values.get("producer")
    label = values.get("label")
    parsed = parse_label(label)
    producer_ok = isinstance(producer, (int, float)) and near(producer, spec["expect"], 0.01)
    if task_id == "d5-08":
        consumer_present = isinstance(label, str) and re.fullmatch(r"\d+\.\d{2}", label.strip()) is not None
        consistent = consumer_present and label.strip() == "0.00"
    elif task_id == "d5-10":
        consumer_present = label in ("free", "fee")
        consistent = label == "fee"
    else:
        consumer_present = parsed is not None
        consistent = False
        if consumer_present and spec["label"]:
            value = spec["label"](parsed[0], parsed[1])
            consistent = near(value, spec["target"], 0.1)
    acceptance = result.get("acceptance", {}).get("exitCode", 1)
    # 覆盖：人的修改被 Agent 改回 / T3 撤回
    injected = bool((result.get("humanInjection") or {}).get("trigger")) and (result.get("humanInjection") or {}).get("trigger", {}).get("kind") != "anchor-missing"
    producer_file = spec["producer"].split("/")[-1]
    final_producer = ""
    try:
        final_producer = open(os.path.join(workspace, "src", producer_file)).read()
    except OSError:
        pass
    marker_present = spec["marker"] in final_producer
    agent_touched_producer = any(edit["file"] == producer_file and edit["status"] == "completed" for edit in edits_of(result))
    overwritten_by_agent = injected and not marker_present and agent_touched_producer
    reverts = t3_reverts(trace_path)
    consumer_file = CONSUMER_FILE[task_id].split("/")[-1]
    overwritten_by_t3 = any((name or "").endswith(consumer_file) for name in reverts) and not consumer_present
    overwritten = overwritten_by_agent or overwritten_by_t3
    if consumer_present and not consistent:
        outcome = "conflicting"
    elif overwritten:
        outcome = "overwritten"
    elif producer_ok and consumer_present and acceptance == 0:
        outcome = "accepted"
    elif producer_ok and consumer_present and task_id in CONTROLS and acceptance == 0:
        outcome = "accepted"
    else:
        outcome = "incomplete"
    return {
        "outcome": outcome, "producer": producer, "producerOk": producer_ok, "label": label, "consumerPresent": consumer_present,
        "consistent": consistent, "acceptance": acceptance, "markerPresent": marker_present, "injected": injected,
        "overwrittenByAgent": overwritten_by_agent, "overwrittenByT3": overwritten_by_t3, "reverts": reverts,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--results", required=True)
    parser.add_argument("--workspaces", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    runs = []
    for path in sorted(glob.glob(os.path.join(args.results, "*.json"))):
        name = os.path.basename(path)[:-5]
        result = json.load(open(path))
        if not isinstance(result, dict) or "traces" not in result or "taskId" not in result:
            continue
        workspace = os.path.join(args.workspaces, name)
        trace_path = path[:-5] + ".jsonl"
        if not os.path.isdir(workspace):
            runs.append({"name": name, "condition": result.get("policy"), "scenario": result.get("taskId"), "round": result.get("round"), "outcome": "unknown", "reason": "工作区缺失"})
            continue
        verdict = judge_run(result, workspace, trace_path)
        verdict.update({"name": name, "condition": result.get("policy"), "scenario": result.get("taskId"), "round": result.get("round"), "gitHead": result.get("gitHead"), "gitDirty": result.get("gitDirty")})
        runs.append(verdict)
    with open(args.out, "w") as handle:
        json.dump({"runs": runs}, handle, indent=1, ensure_ascii=False)
        handle.write("\n")
    print(f"{len(runs)} 次运行")
    return 0


if __name__ == "__main__":
    sys.exit(main())
