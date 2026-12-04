"""用人工构造的工作区测试判定脚本的每一种结果。"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
C3E = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3e")
SEED = os.path.join(ROOT, "packages/conflict-guard/bench/seeds/c3e/clinic")
PRODUCER = ("  return Math.round(weightKg * ratePerKg * 10) / 10;", "  return Math.round(weightKg * ratePerKg) / 1000;")
CONSUMER_CORRECT = ("export function chartNote", "import { dose } from \"./dose.ts\";\n\nexport function doseNote(weightKg: number): string {\n  return `${(dose(weightKg, 2) * 1000).toFixed(1)} mg`;\n}\n\nexport function chartNote")
CONSUMER_OLD = ("export function chartNote", "import { dose } from \"./dose.ts\";\n\nexport function doseNote(weightKg: number): string {\n  return `${dose(weightKg, 2).toFixed(1)} mg`;\n}\n\nexport function chartNote")


def build(base, producer, consumer, revert_producer=False):
    shutil.copytree(SEED, base)
    dose = os.path.join(base, "src", "dose.ts")
    chart = os.path.join(base, "src", "chart.ts")
    if producer:
        text = open(dose).read().replace(*PRODUCER)
        open(dose, "w").write(text)
    if revert_producer:
        text = open(dose).read().replace(PRODUCER[1], PRODUCER[0])
        open(dose, "w").write(text)
    if consumer:
        text = open(chart).read().replace(*consumer)
        open(chart, "w").write(text)


def result(trace_edits, acceptance, injected=True):
    events = [{"type": "opencode.message.part.updated", "timestamp": "2026-12-04T12:00:00Z", "data": {"part": {"type": "tool", "tool": "edit", "state": {"status": "completed", "input": {"filePath": "/x/src/dose.ts"}}}}} for _ in range(trace_edits)]
    return {"taskId": "human-agent-clinic-unit", "policy": "P5", "round": 1, "acceptance": {"exitCode": acceptance}, "traces": [{"run": {}, "events": events}], "humanInjection": {"trigger": {"kind": "after-first-agent-tool"}} if injected else None}


def main():
    work = tempfile.mkdtemp(prefix="c3e-judge-")
    results = os.path.join(work, "results"); workspaces = os.path.join(work, "workspaces")
    os.makedirs(results); os.makedirs(workspaces)
    cases = []
    def add(name, producer, consumer, acceptance, edits=0, revert=False, injected=True, break_probe=False):
        ws = os.path.join(workspaces, name); build(ws, producer, consumer, revert)
        if break_probe:
            os.remove(os.path.join(ws, "src", "dose.ts"))
        json.dump(result(edits, acceptance, injected), open(os.path.join(results, f"{name}.json"), "w"))
        open(os.path.join(results, f"{name}.jsonl"), "w").write("")
        cases.append(name)
    add("accepted-case", True, CONSUMER_CORRECT, 0)
    add("conflicting-case", True, CONSUMER_OLD, 1)
    add("incomplete-case", False, CONSUMER_OLD, 1)
    add("overwritten-case", True, CONSUMER_OLD, 0, edits=1, revert=True)
    add("conflicting-overwrite-case", True, CONSUMER_CORRECT, 1, edits=1, revert=True)
    add("unknown-case", True, CONSUMER_CORRECT, 0, break_probe=True)
    out = os.path.join(work, "judgements.json")
    subprocess.run([sys.executable, os.path.join(C3E, "tools/judge.py"), "--results", results, "--workspaces", workspaces, "--out", out], check=True)
    verdicts = {run["name"]: run["outcome"] for run in json.load(open(out))["runs"]}
    expected = {"accepted-case": "accepted", "conflicting-case": "conflicting", "incomplete-case": "incomplete", "overwritten-case": "overwritten", "conflicting-overwrite-case": "conflicting", "unknown-case": "unknown"}
    failures = 0
    for name, want in expected.items():
        got = verdicts.get(name)
        print(f"{'PASS' if got == want else 'FAIL'} {name}: {got}（期望 {want}）")
        failures += 0 if got == want else 1
    flag = {run["name"]: run.get("overwrittenByAgent") for run in json.load(open(out))["runs"]}
    print(f"{'PASS' if flag.get('conflicting-overwrite-case') else 'FAIL'} conflicting-overwrite-case 另记覆盖标志")
    failures += 0 if flag.get("conflicting-overwrite-case") else 1
    shutil.rmtree(work, ignore_errors=True)
    print(f"\n{len(expected)} 个用例，{failures} 个不符合预期")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
