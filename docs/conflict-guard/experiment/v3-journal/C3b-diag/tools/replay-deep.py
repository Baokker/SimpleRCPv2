"""C3b-diag：把第 2 步记录下来的深判输入直接重发给 MiniMax-M3。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3b-diag/tools/replay-deep.py

输入：
  .test-workspaces/v3-c3b-diag/records/*.json   第 2 步记录的请求与响应
  C3b-diag/rerun/*.jsonl                        第 2 步的守卫轨迹，用于把记录对应到 T2/T3

做法：
  1. 每个记录的请求体原样重发 3 次（与产品完全相同的参数）；
  2. 只对 T3 中 finish_reason=length 的输入做两组对照，各 3 次：
     对照 A：max_tokens=8192，其余不变；
     对照 B：thinking.type=disabled、max_tokens=1024。
  调用计入 v3-c3b-diag 的 deep 预算（上限 150），遇到 429 立即停止。

输出：C3b-diag/replay.json
"""
import glob
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
DIAG = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3b-diag")
RECORDS = os.path.join(ROOT, ".test-workspaces/v3-c3b-diag/records")
RERUN = os.path.join(DIAG, "rerun")
BUDGET_DEFINITION = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/budget.json")
BUDGET_FILE = os.path.join(ROOT, ".test-workspaces/conflict-guard-v3-journal-v3-c3b-diag.json")
SCOPE = "v3-c3b-diag"
ENDPOINT = "https://api.minimaxi.com/v1/chat/completions"


def load_env():
    values = {}
    path = os.path.join(ROOT, ".env")
    if not os.path.exists(path):
        return values
    for line in open(path):
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def consume(amount=1):
    """与 journal-budget.ts 相同的台账格式与上限。"""
    limits = json.load(open(BUDGET_DEFINITION))["scopes"][SCOPE]
    lock = BUDGET_FILE + ".lock"
    for _ in range(100):
        try:
            handle = open(lock, "x")
            break
        except FileExistsError:
            time.sleep(0.02)
    else:
        raise RuntimeError("预算文件正在使用")
    try:
        try:
            state = json.load(open(BUDGET_FILE))
        except FileNotFoundError:
            state = {"scope": SCOPE, "totals": {"fast": 0, "deep": 0, "agentBaseRuns": 0, "agentExecutionsIncludingFollowups": 0, "agentHttpRequests": 0, "usd": 0}, "events": []}
        if state["totals"]["deep"] + amount > limits["deep"]:
            raise RuntimeError("deep 预算即将超过上限，实验已经停止")
        state["totals"]["deep"] += amount
        state["events"].append({"category": "deep", "amount": amount, "time": time.strftime("%Y-%m-%dT%H:%M:%S")})
        with open(BUDGET_FILE, "w") as out:
            json.dump(state, out, indent=2, ensure_ascii=False)
    finally:
        handle.close()
        os.unlink(lock)


def trace_points():
    """把记录对应到 T2/T3：按响应时间匹配最近的 deep 调用事件。"""
    events = []
    for path in glob.glob(os.path.join(RERUN, "*.jsonl")):
        for line in open(path):
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if event.get("type") == "provider_call" and event.get("role") == "deep":
                events.append((event["at"], event.get("point"), event.get("status")))
    return events


def nearest_point(events, at):
    best = None
    for timestamp, point, status in events:
        distance = abs(timestamp - at)
        if best is None or distance < best[0]:
            best = (distance, point, status)
    if best and best[0] <= 5000:
        return best[1], best[2]
    return None, None


def send(body, api_key, timeout=180):
    data = json.dumps(body).encode("utf-8")
    request = urllib.request.Request(ENDPOINT, data=data, method="POST", headers={"content-type": "application/json", "Authorization": f"Bearer {api_key}"})
    started = time.time()
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = json.loads(response.read().decode("utf-8"))
            return {"status": response.status, "latencyMs": round((time.time() - started) * 1000), "raw": payload}
    except urllib.error.HTTPError as error:
        text = error.read().decode("utf-8", "replace")[:500]
        return {"status": error.code, "latencyMs": round((time.time() - started) * 1000), "error": text}
    except Exception as error:  # 网络超时等
        return {"status": None, "latencyMs": round((time.time() - started) * 1000), "error": str(error)[:300]}


def summarize(raw):
    if not raw:
        return {}
    choice = (raw.get("choices") or [{}])[0] or {}
    message = choice.get("message") or {}
    content = message.get("content")
    usage = raw.get("usage") or {}
    decision = None
    if isinstance(content, str):
        try:
            decision = json.loads(content).get("decision")
        except ValueError:
            decision = None
    return {
        "finishReason": choice.get("finish_reason"),
        "promptTokens": usage.get("prompt_tokens"),
        "completionTokens": usage.get("completion_tokens"),
        "reasoningTokens": usage.get("reasoning_tokens") or (usage.get("completion_tokens_details") or {}).get("reasoning_tokens"),
        "contentLength": len(content) if isinstance(content, str) else 0,
        "decision": decision,
    }


def main():
    env = load_env()
    api_key = env.get("MINIMAX_API_KEY")
    if not api_key:
        raise SystemExit("MINIMAX_API_KEY 未配置")
    events = trace_points()
    records = []
    for path in sorted(glob.glob(os.path.join(RECORDS, "*.json"))):
        record = json.load(open(path))
        record["file"] = os.path.basename(path)
        point, status = nearest_point(events, record["at"])
        record["point"] = point
        record["traceStatus"] = status
        records.append(record)
    print(f"记录 {len(records)} 次深判：T2 {sum(1 for r in records if r['point'] == 'T2')}，T3 {sum(1 for r in records if r['point'] == 'T3')}，未知 {sum(1 for r in records if r['point'] is None)}")

    output = {"endpoint": ENDPOINT, "replay": [], "controls": [], "stopped": None}
    for index, record in enumerate(records):
        body = record["request"]["messages"] and {"model": record["request"]["model"], "temperature": record["request"]["temperature"], "n": 1, "thinking": {"type": record["request"]["thinking"]}, "reasoning_split": True, "max_tokens": record["request"]["maxTokens"], "response_format": {"type": "json_object"}, "messages": record["request"]["messages"]}
        trials = []
        for _ in range(3):
            try:
                consume()
            except RuntimeError as error:
                output["stopped"] = str(error)
                break
            result = send(body, api_key)
            if result["status"] == 429:
                output["stopped"] = "429"
                break
            trials.append({"status": result["status"], "latencyMs": result["latencyMs"], **summarize(result.get("raw")), **({"error": result["error"]} if result.get("error") else {})})
        output["replay"].append({"record": record["file"], "point": record["point"], "originalFinishReason": record["response"]["finishReason"], "originalStatus": record["status"], "inputBytes": record["request"]["inputBytes"], "maxTokens": record["request"]["maxTokens"], "trials": trials})
        print(f"replay {index + 1}/{len(records)} point={record['point']} original={record['response']['finishReason']} -> {[t.get('finishReason') for t in trials]}")
        if output["stopped"]:
            break

    if not output["stopped"]:
        truncated = [record for record in records if record["point"] == "T3" and record["response"]["finishReason"] == "length"]
        print(f"截断的 T3 输入 {len(truncated)} 个，做对照 A/B")
        for record in truncated:
            base = {"model": record["request"]["model"], "temperature": record["request"]["temperature"], "n": 1, "reasoning_split": True, "response_format": {"type": "json_object"}, "messages": record["request"]["messages"]}
            for name, body in (
                ("A", {**base, "thinking": {"type": "adaptive"}, "max_tokens": 8192}),
                ("B", {**base, "thinking": {"type": "disabled"}, "max_tokens": 1024}),
            ):
                trials = []
                for _ in range(3):
                    try:
                        consume()
                    except RuntimeError as error:
                        output["stopped"] = str(error)
                        break
                    result = send(body, api_key)
                    if result["status"] == 429:
                        output["stopped"] = "429"
                        break
                    trials.append({"status": result["status"], "latencyMs": result["latencyMs"], **summarize(result.get("raw")), **({"error": result["error"]} if result.get("error") else {})})
                output["controls"].append({"record": record["file"], "control": name, "maxTokens": body["max_tokens"], "thinking": body["thinking"]["type"], "trials": trials})
                print(f"control {name} -> {[t.get('finishReason') for t in trials]}")
                if output["stopped"]:
                    break
            if output["stopped"]:
                break

    with open(os.path.join(DIAG, "replay.json"), "w") as handle:
        json.dump(output, handle, indent=1, ensure_ascii=False)
        handle.write("\n")
    print("stopped:", output["stopped"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
