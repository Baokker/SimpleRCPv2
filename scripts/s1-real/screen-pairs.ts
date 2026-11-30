import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readTrace, replayTrace } from "../../packages/conflict-guard/dist/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

const { values } = parseArgs({
  args: process.argv.slice(2).filter((item) => item !== "--"),
  options: {
    dataset: { type: "string", default: path.join(ROOT, "packages/conflict-guard/bench/datasets/s1-safe-v1") },
    out: { type: "string", default: path.join(ROOT, ".test-workspaces/s1-safe-pairs.json") },
    k: { type: "string", default: "2" },
    only: { type: "string" }
  }
});

type Manifest = {
  groups: Array<{
    id: string;
    project: string;
    seed: number;
    variants: { safe: { id: string; traceFile?: string; trace?: unknown[]; baseline: Record<string, string> } };
  }>;
};
type Label = { id: string; relationGroupId: string; variant: "safe" | "conflict"; label: string };

function main(): void {
  const directory = path.resolve(values.dataset!);
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, "manifest.json"), "utf8")) as Manifest;
  const labels = JSON.parse(fs.readFileSync(path.join(directory, "labels.json"), "utf8")) as Label[];
  const rows: Array<{ id: string; groupId: string; repo: string; pairs: number; judgements: number; decision: string; errors: number; changeUnits: number }> = [];
  for (const group of manifest.groups.filter((item) => !values.only || item.id === values.only)) {
    const label = labels.find((item) => item.relationGroupId === group.id && item.label !== "exclude");
    if (!label) continue;
    const variant = group.variants.safe;
    const text = variant.traceFile ? fs.readFileSync(path.join(directory, variant.traceFile), "utf8") : undefined;
    const trace = text ? readTrace(text) : (variant.trace as never);
    if (!trace) throw new Error(`缺少轨迹：${group.id}`);
    const result = replayTrace(trace, { policy: "P3", k: Number(values.k), seed: group.seed, initialFiles: variant.baseline });
    rows.push({
      id: variant.id,
      groupId: group.id,
      repo: group.project,
      pairs: result.pairs.length,
      judgements: result.judgements.length,
      decision: result.finalDecision,
      errors: result.errors.length,
      changeUnits: result.changeUnits.total,
      grey: result.judgements.filter((judgement) => judgement.verdict.zone === "grey").length
    });
    console.log(JSON.stringify({ group: group.id, repo: group.project, pairs: result.pairs.length, judgements: result.judgements.length, decision: result.finalDecision }));
  }
  fs.mkdirSync(path.dirname(path.resolve(values.out!)), { recursive: true });
  fs.writeFileSync(path.resolve(values.out!), `${JSON.stringify({ k: Number(values.k), rows }, null, 2)}\n`);
  const forming = rows.filter((row) => row.pairs > 0);
  console.log(JSON.stringify({ samples: rows.length, forming: forming.length, repos: new Set(forming.map((row) => row.repo)).size }));
}

main();
