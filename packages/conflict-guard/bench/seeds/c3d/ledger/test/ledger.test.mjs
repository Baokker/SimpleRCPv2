import test from "node:test";
import assert from "node:assert/strict";
import { balance, ordered } from "../src/ledger.ts";
import { statementNote, totalNote } from "../src/statement.ts";

const entries = [
  { id: "a", amount: 10, at: 1 },
  { id: "b", amount: 20, at: 2 },
  { id: "c", amount: 30, at: 3 }
];

test("流水基线", () => {
  assert.equal(balance(entries).amount, 60);
  assert.equal(balance(entries).currency, "CNY");
  assert.deepEqual(ordered(entries).map((entry) => entry.id), ["a", "b", "c"]);
  assert.equal(statementNote(entries), "a");
  assert.equal(totalNote(entries), "60 CNY");
});
