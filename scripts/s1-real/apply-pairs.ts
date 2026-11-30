import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const { values } = parseArgs({
  args: process.argv.slice(2).filter((item) => item !== "--"),
  options: {
    dataset: { type: "string", default: path.join(ROOT, "packages/conflict-guard/bench/datasets/s1-safe-v1") },
    pairs: { type: "string", required: true }
  }
});

type Row = { groupId: string; repo: string; pairs: number; judgements: number; decision: string };
const directory = path.resolve(values.dataset!);
const manifest = JSON.parse(fs.readFileSync(path.join(directory, "manifest.json"), "utf8"));
const labels = JSON.parse(fs.readFileSync(path.join(directory, "labels.json"), "utf8"));
const excluded = JSON.parse(fs.readFileSync(path.join(directory, "excluded.json"), "utf8"));
const screening = JSON.parse(fs.readFileSync(path.resolve(values.pairs!), "utf8")) as { rows: Row[] };
const byGroup = new Map(screening.rows.map((row) => [row.groupId, row]));
for (const group of manifest.groups) {
  const row = byGroup.get(group.id);
  if (!row) continue;
  group.source.pairForming = row.pairs > 0;
  group.source.p3Pairs = row.pairs;
  group.source.p3Judgements = row.judgements;
  group.source.p3Decision = row.decision;
}
const traces: Record<string, string> = {};
for (const group of manifest.groups) {
  const file = group.variants.safe.traceFile;
  if (file) traces[file] = fs.readFileSync(path.join(directory, file), "utf8");
}
const dataset = { manifest, labels, excluded, traces };
const compressed = gzipSync(`${JSON.stringify(dataset)}\n`);
fs.writeFileSync(path.join(directory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
fs.writeFileSync(path.join(directory, "dataset.json.gz"), compressed);
fs.writeFileSync(path.join(directory, "archive-sha256.json"), `${JSON.stringify({ sha256: createHash("sha256").update(compressed).digest("hex"), bytes: compressed.length, traces: Object.keys(traces).length }, null, 2)}\n`);
const samplesPath = path.join(directory, "samples.json");
if (fs.existsSync(samplesPath)) {
  const samples = JSON.parse(fs.readFileSync(samplesPath, "utf8"));
  for (const sample of samples) {
    const group = manifest.groups.find((item: { id: string }) => item.id === sample.id);
    sample.pairs = group?.source?.p3Pairs ?? null;
    sample.pairForming = group?.source?.pairForming ?? null;
  }
  fs.writeFileSync(samplesPath, `${JSON.stringify(samples, null, 2)}\n`);
}
console.log(JSON.stringify({ samples: manifest.groups.length, pairForming: manifest.groups.filter((group: { source?: { pairForming?: boolean } }) => group.source?.pairForming).length }));
