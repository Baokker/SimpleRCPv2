import test from "node:test";
import assert from "node:assert/strict";
import { synthesizeSafeTrace } from "./trace.ts";

function apply(events: ReturnType<typeof synthesizeSafeTrace>): Record<string, string> {
  const files: Record<string, string> = {};
  for (const event of events) {
    if (event.type === "doc_open") files[String(event.file)] = String(event.text);
    if (event.type === "edit") {
      const ops = event.ops as Array<{ from: number; deleted: string; inserted: string }>;
      let text = files[String(event.file)] ?? "";
      for (const op of ops) {
        assert.equal(text.slice(op.from, op.from + op.deleted.length), op.deleted);
        text = text.slice(0, op.from) + op.inserted + text.slice(op.from + op.deleted.length);
      }
      files[String(event.file)] = text;
    }
  }
  return files;
}

test("synthesizes a deterministic interleaved trace that reconstructs both edits", () => {
  const baseline = { "src/a.ts": "export const a = 1;\nexport const b = 2;\n" };
  const left = { "src/a.ts": "export const a = 10;\nexport const b = 2;\n" };
  const right = { "src/a.ts": "export const a = 1;\nexport const b = 20;\n" };
  const first = synthesizeSafeTrace(baseline, left, right, { seed: 20261130, chunkCharacters: 4 });
  const second = synthesizeSafeTrace(baseline, left, right, { seed: 20261130, chunkCharacters: 4 });
  assert.deepEqual(first, second);
  assert.equal(first[0]?.type, "session_start");
  assert.equal(first.filter((event) => event.type === "doc_open").length, 1);
  const edits = first.filter((event) => event.type === "edit");
  assert.ok(edits.length > 0);
  const members = new Set(edits.map((event) => (event.origin as { memberId: string }).memberId));
  assert.deepEqual([...members].sort(), ["candidate", "origin"]);
  const merged = apply(first);
  assert.equal(merged["src/a.ts"], "export const a = 10;\nexport const b = 20;\n");
  const candidate = edits.find((event) => (event.origin as { memberId: string }).memberId === "candidate");
  assert.ok(candidate);
  assert.ok(candidate.at >= 100 && candidate.at <= 60_100);
});
