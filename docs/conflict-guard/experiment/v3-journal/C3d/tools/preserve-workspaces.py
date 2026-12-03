"""把 C3d 运行的工作区复制到 .test-workspaces/v3-c3d/workspaces/<运行名>/（只留源码与 project.json）。

只取本阶段（cutoff 之后创建）的临时根目录，避免 C3c 那样的跨阶段覆盖。
用法：python3 .../preserve-workspaces.py [--cutoff ISO]
"""
import glob
import json
import os
import shutil
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
WORK = os.path.join(ROOT, ".test-workspaces/v3-c3d/workspaces")
CUTOFF = "2026-12-03T16:41:30Z"

cutoff = sys.argv[sys.argv.index("--cutoff") + 1] if "--cutoff" in sys.argv else CUTOFF
candidates = {}
for root in glob.glob(os.path.join(ROOT, ".test-workspaces/stage8-agents-*")):
    for path in glob.glob(os.path.join(root, "projects", "*", "project.json")):
        try:
            project = json.load(open(path))
        except ValueError:
            continue
        name, created, workspace = project.get("name"), project.get("createdAt") or "", project.get("workspacePath")
        if not name or name == "Demo" or not workspace or not os.path.isdir(workspace):
            continue
        if created < cutoff:
            continue
        if name in candidates and candidates[name][0] >= created:
            continue
        candidates[name] = (created, workspace, path)
os.makedirs(WORK, exist_ok=True)
for name, (created, workspace, project_path) in sorted(candidates.items()):
    target = os.path.join(WORK, name)
    shutil.rmtree(target, ignore_errors=True)
    shutil.copytree(workspace, target, ignore=shutil.ignore_patterns("node_modules", ".git"))
    shutil.copyfile(project_path, os.path.join(target, "project.json"))
    print(name, created)
print(f"共 {len(candidates)} 个工作区")
