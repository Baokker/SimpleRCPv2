import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const { values } = parseArgs({
  args: process.argv.slice(2).filter((item) => item !== "--"),
  options: {
    source: { type: "string", required: true },
    out: { type: "string", required: true },
    ids: { type: "string", required: true }
  }
});
const source = path.resolve(values.source!);
const out = path.resolve(values.out!);
const ids = new Set(values.ids!.split(",").map((id) => id.trim()).filter(Boolean));
const manifest = JSON.parse(fs.readFileSync(path.join(source, "manifest.json"), "utf8"));
const labels = JSON.parse(fs.readFileSync(path.join(source, "labels.json"), "utf8"));
const excluded = JSON.parse(fs.readFileSync(path.join(source, "excluded.json"), "utf8"));
const groups = manifest.groups.filter((group: { id: string }) => ids.has(group.id));
const keptLabels = labels.filter((label: { relationGroupId: string }) => ids.has(label.relationGroupId));
manifest.groups = groups;
manifest.split = { development: [], holdout: groups.map((group: { id: string }) => group.id) };
manifest.projects = [...new Set(groups.map((group: { project: string }) => group.project))].sort();
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, "traces"), { recursive: true });
const traces: Record<string, string> = {};
for (const group of groups) {
  const file = group.variants.safe.traceFile;
  if (!file) continue;
  const text = fs.readFileSync(path.join(source, file), "utf8");
  fs.writeFileSync(path.join(out, file), text);
  traces[file] = text;
}
fs.writeFileSync(path.join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
fs.writeFileSync(path.join(out, "labels.json"), `${JSON.stringify(keptLabels, null, 2)}\n`);
fs.writeFileSync(path.join(out, "excluded.json"), `${JSON.stringify(excluded, null, 2)}\n`);
const gzip = await import("node:zlib");
const compressed = gzip.gzipSync(`${JSON.stringify({ manifest, labels: keptLabels, excluded, traces })}\n`);
fs.writeFileSync(path.join(out, "dataset.json.gz"), compressed);
console.log(JSON.stringify({ samples: groups.length, out }));
