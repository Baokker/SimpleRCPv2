import test from "node:test";
import assert from "node:assert/strict";
import { distance, midpoint } from "../src/geo.ts";
import { routeNote } from "../src/route.ts";

test("距离基线", () => {
  assert.equal(distance([0, 0], [3000, 4000]), 5000);
  assert.deepEqual(midpoint([0, 0], [10, 20]), [5, 10]);
  assert.equal(routeNote([0, 0], [3, 4]), "moved");
  assert.equal(routeNote([0, 0], [0, 0]), "same");
});
