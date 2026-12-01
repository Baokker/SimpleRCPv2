"""C3：合并三个场景文件，排除已被替换的两个跨属主场景。

用法（在仓库根目录）：
  python3 docs/conflict-guard/experiment/v3-journal/C3/tools/build-scenarios.py

输入（只读）：
  v2/E3-agent/scenarios.json                 取 4 个人与 Agent、2 个同属主场景
  v2/E3-agent-b3/scenarios-cross.json        取 2 个跨属主场景
  v2/E3-agent-b3/scenarios-taxcents.json     取税额场景

输出：
  v3-journal/C3/scenarios-all.json           9 个场景的合并定义
  v3-journal/C3/scenarios-sources.json       来源文件哈希与场景清单
"""
import hashlib
import json
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
V2 = os.path.join(ROOT, "docs/conflict-guard/experiment/v2")
C3 = os.path.join(ROOT, "docs/conflict-guard/experiment/v3-journal/C3")
EXCLUDED = {"cross-owner-pricing-gross", "cross-owner-calendar-full"}


def read(relative):
    path = os.path.join(V2, relative)
    with open(path, "rb") as handle:
        content = handle.read()
    return json.loads(content), hashlib.sha256(content).hexdigest()


def main():
    primary, primary_hash = read("E3-agent/scenarios.json")
    cross, cross_hash = read("E3-agent-b3/scenarios-cross.json")
    tax, tax_hash = read("E3-agent-b3/scenarios-taxcents.json")
    kept = [scenario for scenario in primary["scenarios"] if scenario["id"] not in EXCLUDED]
    dropped = [scenario["id"] for scenario in primary["scenarios"] if scenario["id"] in EXCLUDED]
    scenarios = kept + cross["scenarios"] + tax["scenarios"]
    os.makedirs(C3, exist_ok=True)
    with open(os.path.join(C3, "scenarios-all.json"), "w") as handle:
        json.dump({"scenarios": scenarios}, handle, indent=1, ensure_ascii=False)
        handle.write("\n")
    sources = {
        "primary": {"file": "E3-agent/scenarios.json", "sha256": primary_hash, "kept": [scenario["id"] for scenario in kept], "excluded": dropped},
        "cross": {"file": "E3-agent-b3/scenarios-cross.json", "sha256": cross_hash, "kept": [scenario["id"] for scenario in cross["scenarios"]]},
        "taxcents": {"file": "E3-agent-b3/scenarios-taxcents.json", "sha256": tax_hash, "kept": [scenario["id"] for scenario in tax["scenarios"]]},
        "total": len(scenarios),
        "categories": {category: sum(1 for scenario in scenarios if scenario["category"] == category) for category in sorted({scenario["category"] for scenario in scenarios})},
    }
    with open(os.path.join(C3, "scenarios-sources.json"), "w") as handle:
        json.dump(sources, handle, indent=1, ensure_ascii=False)
        handle.write("\n")
    print(json.dumps(sources, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
