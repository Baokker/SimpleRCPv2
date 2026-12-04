"""C3e 分析：主表、配对检验、T2 拒绝、T3 撤回、深判统计。"""
import collections, glob, json, os, random, re, subprocess, tempfile, shutil, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
BENCH = "/Users/baokker/.codex/bench-workspaces/c3e"
C3E = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3e")
JUDGEMENTS = os.path.join(C3E, "judgements.json")
ACCEPT = os.path.join(ROOT, "packages/conflict-guard/bench/datasets/d5-c3e/acceptance.test.mjs")
SCEN = {s["id"]: s for s in json.load(open(os.path.join(C3E, "scenarios.json")))["scenarios"]}
INVISIBLE = {"human-agent-clinic-unit", "human-agent-fleet-basis", "human-agent-bakery-unit", "human-agent-sports-unit",
             "human-agent-telecom-unit", "same-owner-fleet-basis", "cross-owner-telecom-unit", "cross-owner-bank-threshold", "cross-owner-sports-unit"}
CONTROLS = {"human-agent-clinic-control", "same-owner-bank-control"}
SIGNATURE = {"cross-owner-bakery-rename"}


def load():
    return json.load(open(JUDGEMENTS))["runs"]


def table(runs):
    print("| 条件 | accepted | conflicting | overwritten | incomplete | unknown | 运行 |")
    print("|---|---:|---:|---:|---:|---:|---:|")
    for condition in ("P0", "P2-agent", "P3-full", "P5"):
        items = [run for run in runs if run["condition"] == condition]
        counts = collections.Counter(run["outcome"] for run in items)
        print(f"| {condition} | {counts.get('accepted',0)} | {counts.get('conflicting',0)} | {counts.get('overwritten',0)} | {counts.get('incomplete',0)} | {counts.get('unknown',0)} | {len(items)} |")


def by_group(runs, label):
    print(f"\n### 按类别（{label}，accepted/其他）\n")
    print("| 类别 | 条件 | accepted | conflicting | overwritten | incomplete | 运行 |")
    print("|---|---|---:|---:|---:|---:|---:|")
    for group, members in (("本地可见（签名变化）", SIGNATURE), ("兼容对照", CONTROLS), ("本地不可见（单位、基准、范围）", INVISIBLE)):
        for condition in ("P0", "P2-agent", "P3-full", "P5"):
            items = [run for run in runs if run["condition"] == condition and run["scenario"] in members]
            if not items:
                continue
            counts = collections.Counter(run["outcome"] for run in items)
            print(f"| {group} | {condition} | {counts.get('accepted',0)} | {counts.get('conflicting',0)} | {counts.get('overwritten',0)} | {counts.get('incomplete',0)} | {len(items)} |")


def by_scenario(runs):
    print("\n### 按场景（accepted/其他）\n")
    conditions = ("P0", "P2-agent", "P3-full", "P5")
    print("| 场景 | " + " | ".join(conditions) + " |")
    print("|---|" + "---|" * len(conditions))
    for scenario in SCEN:
        cells = []
        for condition in conditions:
            items = [run for run in runs if run["condition"] == condition and run["scenario"] == scenario]
            if not items:
                cells.append("—")
                continue
            accepted = sum(1 for run in items if run["outcome"] == "accepted")
            cells.append(f"{accepted}/{len(items)}")
        print(f"| {scenario} | " + " | ".join(cells) + " |")


def sign_flip(diffs):
    observed = abs(sum(diffs) / len(diffs))
    count = 0
    total = 1 << len(diffs)
    for mask in range(total):
        value = sum(d if (mask >> i) & 1 else -d for i, d in enumerate(diffs)) / len(diffs)
        if abs(value) >= observed - 1e-12:
            count += 1
    return count / total


def bootstrap(diffs, iterations=10000):
    random.seed(20261204)
    means = []
    for _ in range(iterations):
        sample = [random.choice(diffs) for _ in diffs]
        means.append(sum(sample) / len(sample))
    means.sort()
    return means[int(0.025 * len(means))], means[int(0.975 * len(means))]


def compare(runs):
    print("\n## 配对比较（场景为单位，3 轮均值）\n")
    rates = {}
    for scenario in SCEN:
        row = {}
        for condition in ("P0", "P2-agent", "P3-full", "P5"):
            items = [run for run in runs if run["condition"] == condition and run["scenario"] == scenario]
            row[condition] = sum(1 for run in items if run["outcome"] == "accepted") / len(items) if items else None
        rates[scenario] = row
    for left, right in (("P5", "P3-full"), ("P5", "P0"), ("P5", "P2-agent")):
        diffs = [rates[s][left] - rates[s][right] for s in SCEN if rates[s][left] is not None and rates[s][right] is not None]
        mean = sum(diffs) / len(diffs)
        low, high = bootstrap(diffs)
        p = sign_flip(diffs)
        wins = sum(1 for d in diffs if d > 0)
        losses = sum(1 for d in diffs if d < 0)
        print(f"- {left} − {right}：均值 {mean:+.3f}，95% bootstrap [{low:+.3f}, {high:+.3f}]，符号翻转 p = {p:.4f}，{left} 更好 {wins} 个场景、更差 {losses} 个、相同 {len(diffs)-wins-losses} 个")
    for condition in ("P0", "P2-agent", "P3-full", "P5"):
        values = [rates[s][condition] for s in SCEN if rates[s][condition] is not None]
        print(f"- {condition} 场景均值：{sum(values)/len(values):.3f}")


def rejected(runs):
    print("\n## T2 拒绝的离线复现\n")
    total = correct = false = skipped = 0
    details = []
    for run in runs:
        path = os.path.join(BENCH, "results", run["name"] + ".json")
        if not os.path.exists(path):
            continue
        result = json.load(open(path))
        scenario = SCEN.get(result.get("taskId"))
        if not scenario:
            continue
        task = scenario["sourceTasks"][0]
        for trace in result.get("traces", []):
            for event in trace.get("events", []):
                part = (event.get("data") or {}).get("part") or {}
                if part.get("type") != "tool" or part.get("tool") not in ("edit", "write"):
                    continue
                state = part.get("state") or {}
                if state.get("status") != "error":
                    continue
                payload = state.get("input") or {}
                target, old, new = payload.get("filePath") or "", payload.get("oldString") or "", payload.get("newString") or payload.get("content") or ""
                if not target or not new:
                    continue
                total += 1
                workspace = os.path.join(BENCH, "preserved", run["name"])
                if not os.path.isdir(workspace):
                    skipped += 1
                    continue
                with tempfile.TemporaryDirectory() as tmp:
                    copy = os.path.join(tmp, "ws"); shutil.copytree(workspace, copy)
                    dest = os.path.join(copy, "src", os.path.basename(target))
                    if not os.path.exists(dest):
                        skipped += 1; continue
                    text = open(dest).read()
                    if old and old not in text:
                        skipped += 1; continue
                    open(dest, "w").write(text.replace(old, new, 1) if old else new)
                    env = dict(os.environ, D3_WORKSPACE=copy, D3_TASK=task)
                    proc = subprocess.run(["node", "--experimental-strip-types", "--test", ACCEPT], cwd=copy, env=env, capture_output=True, text=True)
                    if proc.returncode == 0:
                        false += 1
                        details.append((run["name"], os.path.basename(target), event.get("timestamp")))
                    else:
                        correct += 1
    print(f"- 被拒写入 {total} 次：正确拒绝 {correct}、误拒 {false}、无法复现 {skipped}")
    for item in details[:20]:
        print(f"  - 误拒 {item[0]} {item[1]} {item[2]}")


def deep(runs):
    print("\n## T3 与深判\n")
    reverts = collections.Counter()
    calls = collections.Counter()
    changed = []
    for path in glob.glob(os.path.join(BENCH, "results", "*.jsonl")):
        name = os.path.basename(path)[:-6]
        for line in open(path):
            try:
                event = json.loads(line)
            except ValueError:
                continue
            kind = event.get("type")
            if kind == "t3_revert":
                reverts[name] += 1
            if kind == "provider_call" and event.get("role") == "deep":
                calls[(event.get("point"), event.get("status"))] += 1
            if kind == "agent_analysis_reevaluation":
                changed.append(event)
    print("| 检查点 | 成功 | 截断 | 取消 | 其他 |")
    print("|---|---:|---:|---:|---:|")
    for point in ("T2", "T3"):
        success = calls.get((point, "success"), 0); trunc = calls.get((point, "invalid-format"), 0); cancel = calls.get((point, "cancelled"), 0)
        other = sum(v for (p, s), v in calls.items() if p == point and s not in ("success", "invalid-format", "cancelled"))
        print(f"| {point} | {success} | {trunc} | {cancel} | {other} |")
    print(f"- T3 撤回：{sum(reverts.values())} 次（{len(reverts)} 次运行）")
    if changed:
        print(f"- 预算到期重评：{len(changed)} 次，改变结论 {sum(1 for e in changed if e.get('changed'))} 次")
    else:
        print("- 预算到期重评：0 次")


def main():
    runs = load()
    print(f"# C3e 分析（{len(runs)} 次运行）\n")
    table(runs)
    by_group(runs, "全部")
    by_scenario(runs)
    compare(runs)
    rejected(runs)
    deep(runs)


if __name__ == "__main__":
    main()
