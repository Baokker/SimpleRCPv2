import test from "node:test";
import assert from "node:assert/strict";
import { fee } from "../src/fees.ts";
import { accountMask } from "../src/account.ts";

test("手续费输入与账号掩码", () => {
  assert.throws(() => fee(-1), RangeError);
  assert.equal(typeof fee(100), "number");
  assert.equal(accountMask("6222021234567890"), "************7890");
});
