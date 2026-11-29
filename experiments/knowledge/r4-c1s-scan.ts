import fs from "node:fs/promises";
import path from "node:path";
import {exportAgentsMarkdown} from "../../apps/server/src/knowledge/documentIO.js";
import {dataset, platformRoot} from "./common.js";
import {conditionCards, c1sTaskPaths} from "./k3.js";

const rows: any[] = [];
for (const [scale, library] of [[40, "trapbench/cards/library.json"], [500, "trapbench/cards/library-500.json"]] as Array<[number, string]>) {
  const data = await dataset(library);
  for (const task of data.tasks) {
    const paths = await c1sTaskPaths(task);
    const setup = conditionCards(data, task, "C1s", paths.taskDirectories);
    const markdown = exportAgentsMarkdown(setup.cards);
    rows.push({
      scale, task: task.id, repository: task.repository, kind: task.kind,
      taskDirectories: paths.taskDirectories, taskPaths: paths.taskPaths,
      selected: setup.cards.length, chars: markdown.length,
      estimatedTokens: Math.ceil(markdown.length / 4),
      targetIncluded: setup.selection?.targetIncluded ?? false,
      projectLevelCards: setup.selection?.projectLevelCards ?? 0,
      selectedCardIds: setup.cards.map(card => card.id),
    });
  }
}
const output = path.resolve(platformRoot, "experiments/knowledge/runs/r4-scale-v31");
await fs.writeFile(path.join(output, "c1s-selection.json"), JSON.stringify(rows, null, 2) + "\n");
const lines = ["# C1s-prompt 全任务选择扫描", "", "不运行 Agent；任务路径 = C2 activeFiles ∪ 任务提示中的工作区路径（含待新增文件）。卡片目录 = appliesTo 模式目录，否则锚点/evidenceRefs 文件目录；项目级全部写入。", "", "| 规模 | 任务 | 选中卡片 | 字符数 | 估算 token | 目标卡在内 | 项目级卡片 |", "| ---: | --- | ---: | ---: | ---: | --- | ---: |"];
for (const row of rows) lines.push(`| ${row.scale} | ${row.task} | ${row.selected} | ${row.chars} | ${row.estimatedTokens} | ${row.targetIncluded} | ${row.projectLevelCards} |`);
lines.push("");
lines.push("项目级卡片：40 规模 R1 0、R2 0；500 规模 R1 6、R2 4。");
await fs.writeFile(path.join(output, "c1s-selection.md"), lines.join("\n") + "\n");
console.log(JSON.stringify({rows: rows.length, targetsMissing: rows.filter(row => !row.targetIncluded).map(row => `${row.scale}/${row.task}`)}));
