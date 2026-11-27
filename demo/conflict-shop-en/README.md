# conflict-shop-en

A shopping example written in TypeScript. Node.js 22.18 or newer can run the tests; the project has no external dependencies.

```bash
pnpm --dir demo/conflict-shop-en test
```

| File | Contents |
|---|---|
| `src/types.ts` | `CartItem`, `Money`, `Currency`, `DiscountRule` |
| `src/pricing.ts` | `applyDiscount`, `formatMoney`, `PriceRule`, `SeasonalRule` |
| `src/cart.ts` | `Cart.items`, `Cart.add`, `Cart.total` |
| `src/checkout.ts` | `checkout` calls `Cart.total` and `formatMoney` |
| `src/index.ts` | re-exports the price functions and `Cart` |
| `src/report.ts` | `discountedReport` calls the price function through the re-export; separate `reportTime` |
| `test/shop.test.mjs` | uses `node:test` to check discounts, the cart and the report |

The project contains seven relations: `call`, `value-reference`, `type-reference`, `inheritance`, `implementation`, `state-read` and `state-write`. The `discountedReport` call path goes through `src/index.ts`.

Demo operations:

1. Alice changes `applyDiscount` from `price * (1 - rate)` to `price - price * rate`, and Bob changes `checkout` from `cart.total()` to `cart.total() + 1`. The two edits form a two-hop candidate pair through `Cart.total`. A later stage can change Alice's return semantics to return the discount amount and show a dependent that still uses the value as the final price.
2. Bob restores `checkout` and changes `reportTime` from `"Shop report"` to `"Daily report"`. The candidate entry closes and the count of unrelated change units grows.
3. Both members edit `Cart.total`, changing the discount argument and the initial `amount`; a zero-distance candidate pair appears.

See [manual acceptance](../../docs/conflict-guard/manual-acceptance.md) for startup, import and panel operations.
