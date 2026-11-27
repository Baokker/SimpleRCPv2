import assert from "node:assert/strict";
import { test } from "node:test";
import { Cart } from "../src/cart.ts";
import { checkout } from "../src/checkout.ts";
import { applyDiscount, SeasonalRule } from "../src/pricing.ts";
import { discountedReport } from "../src/report.ts";

test("discount returns the discounted price", () => { assert.equal(applyDiscount(100, 0.1), 90); });
test("checkout uses the discounted cart total", () => {
  const cart = new Cart();
  cart.add({ title: "Notebook", price: 10, quantity: 2 });
  assert.equal(cart.total(), 18);
  assert.equal(checkout(cart), "USD 18.00");
});
test("seasonal rule and re-exported report use the discounted price", () => {
  assert.equal(new SeasonalRule().apply(100), 80);
  assert.equal(discountedReport(100), 90);
});
