import assert from "node:assert/strict";
import test from "node:test";
import commerce from "../dist/commerce-test/index.js";

const { reconcileAccounting } = commerce;
const asset = { asset: "tUSD8", decimals: 6 };
const transfer = (from, to, amount) => ({ from, to, amount });
const run = (events, options = {}) => reconcileAccounting({
  asset, escrowAddress: "kernel", ...options,
  actions: events.map(([event, transfers], index) => ({ ...event, id: String(index), occurredAt: index, transfers })),
});
const amount = (result, entity, account, reference) =>
  result.balances.find(row => row.entity === entity && row.account === account && row.reference === reference)?.units ?? 0n;

test("vault movements, immediate reservation release and immediate payment", () => {
  const obligation = { id: "p", debtor: "a", creditor: "b", amount: 20n };
  const result = run([
    [{ kind: "deposit", vault: "a", wallet: "owner", amount: 100n }, [transfer("owner", "a", 100n)]],
    [{ kind: "reserve", obligation }, []],
    [{ kind: "release", obligation }, []],
    [{ kind: "reserve", obligation }, []],
    [{ kind: "immediate", obligation }, [transfer("a", "b", 20n)]],
    [{ kind: "withdrawal", vault: "a", wallet: "owner", amount: 10n }, [transfer("a", "owner", 10n)]],
  ]);
  assert.deepEqual(result.exceptions, []);
  assert.equal(amount(result, "a", "vault_cash"), 70n);
  assert.equal(amount(result, "a", "reserved_cash", "p"), 0n);
  assert.equal(amount(result, "a", "expense"), 20n);
  assert.equal(amount(result, "b", "revenue"), 20n);
});

test("net clearing closes gross liabilities without extra revenue or touching escrow", () => {
  const obligations = [
    { id: "ab", debtor: "a", creditor: "b", amount: 45n },
    { id: "bc", debtor: "b", creditor: "c", amount: 25n },
    { id: "ca", debtor: "c", creditor: "a", amount: 15n },
  ];
  const result = run([
    [{ kind: "fund", orderId: "order", payer: "customer", amount: 50n }, [transfer("customer", "kernel", 50n)]],
    ...obligations.map(obligation => [{ kind: "accept", obligation }, []]),
    [{ kind: "clear", obligations, gross: 85n, residual: 30n }, [transfer("a", "b", 20n), transfer("a", "c", 10n)]],
    [{ kind: "milestone", orderId: "order", payer: "customer", recipient: "supplier", amount: 10n }, [transfer("kernel", "supplier", 10n)]],
    [{ kind: "refund", orderId: "order", payer: "customer", amount: 40n }, [transfer("kernel", "customer", 40n)]],
  ], { opening: [{ entity: "a", account: "vault_cash", units: 30n }] });
  assert.deepEqual(result.exceptions, []);
  assert.equal(amount(result, "b", "revenue"), 45n);
  assert.equal(amount(result, "b", "vault_cash"), 20n);
  assert.equal(amount(result, "b", "receivable", "ab"), 0n);
  assert.equal(amount(result, "a", "payable", "ab"), 0n);
  assert.equal(amount(result, "supplier", "wallet_cash"), 10n);
  assert.equal(amount(result, "customer", "restricted_escrow", "order"), 0n);
});

test("direct settlement and mutual resolution classify forgiveness without duplicating revenue", () => {
  const obligation = { id: "p", debtor: "a", creditor: "b", amount: 20n };
  const second = { ...obligation, id: "q" };
  const result = run([
    [{ kind: "accept", obligation }, []],
    [{ kind: "direct", obligation }, [transfer("a", "b", 20n)]],
    [{ kind: "accept", obligation: second }, []],
    [{ kind: "resolve", obligation: second, payment: 5n }, [transfer("a", "b", 5n)]],
  ], { opening: [{ entity: "a", account: "vault_cash", units: 25n }] });
  assert.deepEqual(result.exceptions, []);
  assert.equal(amount(result, "b", "revenue"), 40n);
  assert.equal(amount(result, "b", "vault_cash"), 25n);
  assert.equal(amount(result, "b", "forgiveness_loss"), 15n);
  assert.equal(amount(result, "a", "forgiveness_gain"), 15n);
});

test("wrong recipient rejects the entire action and missing events and balance mismatches are visible", () => {
  const result = run([
    [{ kind: "fund", orderId: "order", payer: "customer", amount: 10n }, [transfer("customer", "kernel", 10n)]],
    [{ kind: "milestone", orderId: "order", payer: "customer", recipient: "supplier", amount: 10n }, [transfer("kernel", "other", 10n)]],
    [{ kind: "completion", orderId: "order", payer: "customer", recipient: "provider", amount: 0n }, []],
  ], {
    expectedEventIds: ["0", "1", "2", "missing"],
    observed: [{ entity: "customer", account: "restricted_escrow", reference: "order", units: 0n }],
  });
  assert.equal(result.reconciled, false);
  assert.equal(result.entries.length, 1);
  assert.equal(amount(result, "customer", "restricted_escrow", "order"), 10n);
  assert.equal(result.exceptions.length, 4);
});
