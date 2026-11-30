import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const requireFromPackage = createRequire(new URL("../../packages/conflict-guard/package.json", import.meta.url));
const diff = requireFromPackage("fast-diff") as { EQUAL: number; DELETE: number; INSERT: number; (before: string, after: string): Array<[number, string]> };
const Y = requireFromPackage("yjs") as typeof import("yjs");

export type SafeTraceEvent = Record<string, unknown> & { schema: 3; seq: number; at: number; type: string };

export interface SafeTraceOptions {
  seed: number;
  chunkCharacters?: number;
  startGapMs?: [number, number];
  pauseEveryCharacters?: number;
  pauseRangeMs?: [number, number];
}

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function createRandom(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => (state = (state * 1_664_525 + 1_013_904_223) >>> 0);
  return { nextInt: (max: number) => next() % max, nextUnit: () => next() / 4_294_967_296 };
}

/**
 * Synthesize a schema-3 collaboration trace for two collaborators editing the
 * files in `baseline` into `left` and `right`.
 *
 * The timing model is the one used by src/bench/generator.ts: character
 * intervals are the sum of four uniforms, mapped through a log-symmetric
 * distribution (65-350 ms, median ~150 ms), with a 1800-7000 ms pause every
 * `pauseEveryCharacters`. Real-repository diffs are much larger than the
 * synthetic ones, so consecutive characters are grouped into chunks of at most
 * `chunkCharacters` while the timestamps still advance per character.
 */
export function synthesizeSafeTrace(
  baseline: Record<string, string>,
  left: Record<string, string>,
  right: Record<string, string>,
  options: SafeTraceOptions
): SafeTraceEvent[] {
  const seed = options.seed;
  const chunkCharacters = Math.max(1, options.chunkCharacters ?? 32);
  const pauseEvery = options.pauseEveryCharacters ?? 24;
  const [gapLow, gapHigh] = options.startGapMs ?? [0, 60_000];
  const [pauseLow, pauseHigh] = options.pauseRangeMs ?? [1800, 7000];
  const random = createRandom(seed);
  const schedule = (["simultaneous", "sequential", "alternating"] as const)[seed % 3];
  const events: SafeTraceEvent[] = [
    {
      schema: 3,
      seq: 1,
      at: 0,
      type: "session_start",
      mode: "rules",
      pairRevisionMode: "judged-input",
      seed,
      config: { idleMs: 1500, maxBatchDurationMs: 5000, activeIdleMs: 600000 },
      typing: { pauseEveryCharacters: pauseEvery, schedule, startGapMs: [gapLow, gapHigh], chunkCharacters }
    }
  ];
  for (const file of Object.keys(baseline).sort()) {
    events.push({ schema: 3, seq: events.length + 1, at: 0, type: "doc_open", file, text: baseline[file]!, textHash: hash(baseline[file]!) });
  }

  interface Edit { file: string; memberId: string; at: number; block: string; deleted: string; inserted: string }
  const edits: Edit[] = [];
  const cursors: Array<{ file: string; memberId: string; at: number }> = [];
  const documents = new Map<string, any>();
  const anchors = new Map<string, any>();
  for (const file of Object.keys(baseline).sort()) {
    const document = new Y.Doc();
    document.clientID = documents.size + 1;
    document.getText("content").insert(0, baseline[file]!);
    documents.set(file, document);
  }

  let leftFinish = 100;
  for (const [actorIndex, memberId, changes] of [[0, "origin", left], [1, "candidate", right]] as const) {
    const start = actorIndex === 0 ? 100 : 100 + gapLow + random.nextInt(Math.max(1, gapHigh - gapLow + 1));
    let at = start;
    let actorCharacters = 0;
    for (const [file, after] of Object.entries(changes).sort(([leftFile], [rightFile]) => leftFile.localeCompare(rightFile))) {
      if (after === baseline[file]) continue;
      const before = baseline[file] ?? "";
      let offset = 0;
      let blockIndex = 0;
      const parts = diff(before, after);
      for (let part = 0; part < parts.length; part += 1) {
        const [operation, text] = parts[part]!;
        if (operation === diff.EQUAL) {
          offset += text.length;
          continue;
        }
        let removed = "";
        let added = "";
        while (part < parts.length && parts[part]![0] !== diff.EQUAL) {
          const [kind, content] = parts[part]!;
          if (kind === diff.DELETE) removed += content;
          else added += content;
          part += 1;
        }
        part -= 1;
        const block = `${memberId}:${file}:${blockIndex++}`;
        anchors.set(block, Y.createRelativePositionFromTypeIndex(documents.get(file)!.getText("content"), offset, -1));
        const total = Math.max(removed.length, added.length);
        for (let position = 0; position < total; position += chunkCharacters) {
          const deleted = removed.slice(position, position + chunkCharacters);
          const inserted = added.slice(position, position + chunkCharacters);
          if (actorCharacters > 0 && actorCharacters % pauseEvery === 0) {
            cursors.push({ file, memberId, at: at + 1 });
            at += pauseLow + random.nextInt(Math.max(1, pauseHigh - pauseLow + 1));
          }
          edits.push({ file, memberId, at, block, deleted, inserted });
          const characters = Math.max(deleted.length, inserted.length);
          actorCharacters += characters;
          for (let index = 0; index < characters; index += 1) {
            const sample = random.nextUnit() + random.nextUnit() + random.nextUnit() + random.nextUnit() - 2;
            at += Math.max(65, Math.min(350, Math.round(150 * Math.exp(sample * 0.65))));
          }
        }
        offset += removed.length;
      }
      cursors.push({ file, memberId, at: at + 1 });
    }
    if (actorIndex === 0) leftFinish = at;
    if (actorIndex === 1 && schedule === "sequential") {
      // Sequential mode is represented by the sampled start gap; no extra shift.
      void leftFinish;
    }
  }

  const revisions = new Map<string, number>();
  const ordered = edits.sort((a, b) => a.at - b.at || a.memberId.localeCompare(b.memberId));
  for (const edit of ordered) {
    const document = documents.get(edit.file)!;
    const text = document.getText("content");
    const absolute = Y.createAbsolutePositionFromRelativePosition(anchors.get(edit.block)!, document);
    if (!absolute) throw new Error(`编辑锚点不可用：${edit.file}`);
    const from = absolute.index;
    const deleted = text.toString().slice(from, from + edit.deleted.length);
    if (edit.deleted && deleted !== edit.deleted) throw new Error(`文本区域发生重叠：${edit.file}`);
    document.transact(() => {
      if (deleted) text.delete(from, deleted.length);
      if (edit.inserted) text.insert(from, edit.inserted);
    });
    anchors.set(edit.block, Y.createRelativePositionFromTypeIndex(text, from + edit.inserted.length, -1));
    const revision = (revisions.get(edit.file) ?? 0) + 1;
    revisions.set(edit.file, revision);
    events.push({
      schema: 3,
      seq: 0,
      at: edit.at,
      type: "edit",
      file: edit.file,
      origin: { kind: "human", memberId: edit.memberId },
      ops: [{ from, deleted, inserted: edit.inserted }],
      revisionAfter: revision
    });
  }
  for (const cursor of cursors) {
    events.push({ schema: 3, seq: 0, at: cursor.at, type: "cursor", memberId: cursor.memberId, file: cursor.file, position: { lineNumber: 1, column: 1 } });
  }
  const lastEdit = ordered.at(-1);
  if (lastEdit) {
    events.push({
      schema: 3,
      seq: 0,
      at: Math.max(...events.map((event) => event.at)) + 600_001,
      type: "cursor",
      memberId: lastEdit.memberId,
      file: lastEdit.file,
      position: { lineNumber: 1, column: 1 }
    });
  }
  events.sort((a, b) => a.at - b.at || (a.type === "edit" ? 1 : 0) - (b.type === "edit" ? 1 : 0));
  events.forEach((event, index) => {
    event.seq = index + 1;
  });
  for (const document of documents.values()) document.destroy();
  return events;
}
