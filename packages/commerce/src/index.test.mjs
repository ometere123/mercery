import test from "node:test";
import assert from "node:assert/strict";
import {
  buildEnterpriseFinancialReport,
  addMoney,
  canonicalJson,
  createDecisionRecord,
  decisionPayloadHash,
  decisionSignaturePayload,
  evaluateEnterprisePolicy,
  formatMoney,
  money,
  parseMoney,
  validateJournalEntry,
  verifyDecisionChain,
} from "../dist/commerce-test/index.js";

const cash = n => money("tUSD8", 6, BigInt(n));
const policy = overrides => ({
  id: "policy-7",
  version: 3,
  asset: "tUSD8",
  decimals: 6,
  expiresAt: 2_000,
  minimumMarginBps: 2_000,
  maximumPerOrder: cash(80_000_000),
  maximumCumulativeSpend: cash(500_000_000),
  approvedSuppliers: ["supplier-a"],
  approvedServices: ["normalization"],
  ...overrides,
});
const facts = overrides => ({
  enterpriseId: "enterprise-1",
  evaluatedAt: 1_000,
  orderId: "order-unique-1",
  supplierId: "supplier-a",
  serviceId: "normalization",
  paymentMode: "immediate",
  estimatedRevenue: cash(100_000_000),
  estimatedCost: cash(60_000_000),
  orderSpendToDate: cash(0),
  requestedImmediateReservation: cash(60_000_000),
  cash: cash(200_000_000),
  reserves: cash(10_000_000),
  immediateReservations: cash(20_000_000),
  payables: cash(10_000_000),
  cumulativeSpend: cash(50_000_000),
  ...overrides,
});

test("controller allows policy-compliant work and denies expired policy", () => {
  const allowed = evaluateEnterprisePolicy(policy(), facts());
  assert.equal(allowed.status, "allow");
  assert.equal(allowed.outcome.availableCashBefore.atomicUnits, 160_000_000n);
  assert.equal(allowed.outcome.projectedMarginBps, 4_000);
  const denied = evaluateEnterprisePolicy(policy({ expiresAt: 1_000 }), facts());
  assert.equal(denied.status, "deny");
  assert.deepEqual(denied.rules, ["POLICY_EXPIRED"]);
});

test("controller proposes the exact out-of-policy purchase for owner approval", () => {
  const result = evaluateEnterprisePolicy(policy(), facts({ supplierId: "supplier-unlisted", estimatedCost: cash(90_000_000), requestedImmediateReservation: cash(90_000_000) }));
  assert.equal(result.status, "approval_required");
  assert.deepEqual(result.rules, ["UNAPPROVED_SUPPLIER", "PER_ORDER_LIMIT", "MARGIN_FLOOR"]);
  assert.deepEqual(result.approvalProposal, {
    kind: "owner_approval",
    enterpriseId: "enterprise-1",
    policyId: "policy-7",
    policyVersion: 3,
    orderId: "order-unique-1",
    supplierId: "supplier-unlisted",
    serviceId: "normalization",
    paymentMode: "immediate",
    requestedCost: cash(90_000_000),
    orderSpendToDate: cash(0),
    projectedOrderSpend: cash(90_000_000),
    estimatedRevenue: cash(100_000_000),
    estimatedCost: cash(90_000_000),
    violatedRules: ["UNAPPROVED_SUPPLIER", "PER_ORDER_LIMIT", "MARGIN_FLOOR"],
  });
});

test("controller accounts for order history, total spend, service access and liquidity", () => {
  const result = evaluateEnterprisePolicy(policy(), facts({
    serviceId: "unapproved-service",
    orderSpendToDate: cash(30_000_000),
    cumulativeSpend: cash(450_000_000),
    cash: cash(90_000_000),
  }));
  assert.equal(result.status, "approval_required");
  assert.deepEqual(result.rules, ["UNAPPROVED_SERVICE", "PER_ORDER_LIMIT", "CUMULATIVE_SPEND_LIMIT", "INSUFFICIENT_AVAILABLE_CASH"]);
  assert.equal(result.action.projectedOrderSpend.atomicUnits, 90_000_000n);
  assert.equal(result.action.projectedCumulativeSpend.atomicUnits, 510_000_000n);
});

test("decision records hash a canonical chain and detect tampering", async () => {
  const first = await createDecisionRecord({
    enterpriseId: "enterprise-1", sequence: 1, previousHash: null, recordedAt: 1,
    policy: { version: 2, id: "p" }, input: { cost: 4n, revenue: 7n },
    action: { orderId: "o-1" }, outcome: { status: "allow" },
  });
  const second = await createDecisionRecord({
    enterpriseId: "enterprise-1", sequence: 2, previousHash: first.hash, recordedAt: 2,
    policy: { id: "p", version: 2 }, input: { revenue: 8n, cost: 5n },
    action: { orderId: "o-2" }, outcome: { status: "allow" },
  });
  assert.deepEqual(await verifyDecisionChain([first, second]), { valid: true });
  const tampered = [{ ...first, outcome: { status: "approval_required" } }, second];
  assert.deepEqual(await verifyDecisionChain(tampered), { valid: false, index: 0, reason: "payload_tampered" });
});

test("decision signing payload is deterministic across object key order", async () => {
  const left = { enterpriseId: "e", sequence: 1, previousHash: null, recordedAt: 10, policy: { id: "p", version: 1 }, input: { a: 1, b: 2 }, action: { kind: "x" }, outcome: { status: "allow" } };
  const right = { outcome: { status: "allow" }, action: { kind: "x" }, input: { b: 2, a: 1 }, policy: { version: 1, id: "p" }, recordedAt: 10, previousHash: null, sequence: 1, enterpriseId: "e" };
  assert.equal(await decisionPayloadHash(left), await decisionPayloadHash(right));
  const payload = decisionSignaturePayload({ payloadHash: await decisionPayloadHash(left) });
  assert.equal(payload, decisionSignaturePayload({ payloadHash: await decisionPayloadHash(right) }));
  assert.match(payload, /^MERCERY_DECISION_V1:0x[0-9a-f]{64}$/);
  assert.equal(canonicalJson({ amount: 2n }), '{"amount":{"$bigint":"2"}}');
});

test("journal validation accepts balanced entries and rejects imbalance", () => {
  const entry = {
    id: "j-1", enterpriseId: "enterprise-1", occurredAt: 100, sourceEventId: "evt-1",
    lines: [
      { account: "cash", side: "debit", amount: cash(25_000_000) },
      { account: "revenue", side: "credit", amount: cash(25_000_000) },
    ],
  };
  assert.equal(validateJournalEntry(entry).balanced, true);
  assert.throws(() => validateJournalEntry({ ...entry, lines: [entry.lines[0], { ...entry.lines[1], amount: cash(24_999_999) }] }), /unbalanced journal/);
});

test("enterprise report applies explicit events to cash, reservations, payables and P&L", () => {
  const report = buildEnterpriseFinancialReport("enterprise-1", {
    cash: cash(100_000_000), reserves: cash(10_000_000), immediateReservations: cash(0), payables: cash(0),
  }, [
    { id: "1", enterpriseId: "enterprise-1", occurredAt: 1, kind: "revenue_recognized", amount: cash(40_000_000) },
    { id: "2", enterpriseId: "enterprise-1", occurredAt: 2, kind: "cost_recognized", amount: cash(15_000_000), orderId: "o1" },
    { id: "3", enterpriseId: "enterprise-1", occurredAt: 3, kind: "immediate_reserved", amount: cash(20_000_000), orderId: "o2" },
    { id: "4", enterpriseId: "enterprise-1", occurredAt: 4, kind: "payable_opened", amount: cash(30_000_000), payableId: "p1" },
    { id: "5", enterpriseId: "enterprise-1", occurredAt: 5, kind: "cash_received", amount: cash(5_000_000) },
  ], 5);
  assert.equal(report.cash.atomicUnits, 105_000_000n);
  assert.equal(report.availableCash.atomicUnits, 45_000_000n);
  assert.equal(report.netIncome.atomicUnits, 25_000_000n);
  assert.equal(report.cumulativeSpend.atomicUnits, 15_000_000n);
  assert.throws(() => buildEnterpriseFinancialReport("enterprise-1", {
    cash: cash(100_000_000), reserves: cash(0), immediateReservations: cash(0), payables: cash(0),
  }, [
    { id: "dup", enterpriseId: "enterprise-1", occurredAt: 1, kind: "cash_received", amount: cash(1) },
    { id: "dup", enterpriseId: "enterprise-1", occurredAt: 2, kind: "cash_received", amount: cash(1) },
  ], 2), /duplicate financial event/);
});

test("money parsing and formatting preserve token units without floating point", () => {
  const value = parseMoney("tUSD8", 6, "900719925474.123456");
  assert.equal(value.atomicUnits, 900719925474123456n);
  assert.equal(formatMoney(value), "900719925474.123456");
  assert.throws(() => parseMoney("tUSD8", 6, "0.0000001"), /precision/);
  const cents = money("tUSD8", 2, 100n);
  const micros = money("tUSD8", 6, 100n);
  assert.throws(() => addMoney(cents, micros), /asset or decimals mismatch/);
});
