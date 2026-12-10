import assert from "node:assert/strict";
import { test } from "node:test";
import { minimumSequentialLiquidity } from "./sequential-liquidity.mjs";

test("direct settlement reuses receipts but needs more opening cash than netting", () => {
  const payments = [
    { debtor: 1, creditor: 2, amount: 45_000n },
    { debtor: 2, creditor: 3, amount: 25_000n },
    { debtor: 3, creditor: 1, amount: 15_000n },
  ];
  assert.equal(minimumSequentialLiquidity(payments), 45_000n);
  assert.equal(minimumSequentialLiquidity(payments, new Map([[1, 30_000n]])), 15_000n);
});
