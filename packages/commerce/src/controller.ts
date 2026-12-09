import { assertNonNegative, assertSameAsset, money, type Money } from "./money";

export type EnterprisePolicy = Readonly<{
  id: string;
  version: number;
  asset: string;
  decimals: number;
  expiresAt: number;
  minimumMarginBps: number;
  maximumPerOrder: Money;
  maximumCumulativeSpend: Money;
  approvedSuppliers: readonly string[];
  approvedServices: readonly string[];
}>;

export type ControllerFacts = Readonly<{
  enterpriseId: string;
  evaluatedAt: number;
  orderId: string;
  supplierId: string;
  serviceId: string;
  paymentMode: "immediate" | "deferred";
  estimatedRevenue: Money;
  estimatedCost: Money;
  orderSpendToDate: Money;
  requestedImmediateReservation: Money;
  cash: Money;
  reserves: Money;
  immediateReservations: Money;
  payables: Money;
  cumulativeSpend: Money;
}>;

export type ControllerRule =
  | "POLICY_EXPIRED"
  | "UNAPPROVED_SUPPLIER"
  | "UNAPPROVED_SERVICE"
  | "PER_ORDER_LIMIT"
  | "CUMULATIVE_SPEND_LIMIT"
  | "MARGIN_FLOOR"
  | "INSUFFICIENT_AVAILABLE_CASH";

export type ControllerDecision = Readonly<{
  status: "allow" | "deny" | "approval_required";
  rules: readonly ControllerRule[];
  policyId: string;
  policyVersion: number;
  input: ControllerFacts;
  action: Readonly<{
    kind: "purchase";
    orderId: string;
    supplierId: string;
    serviceId: string;
    paymentMode: "immediate" | "deferred";
    amount: Money;
    projectedOrderSpend: Money;
    projectedCumulativeSpend: Money;
  }>;
  outcome: Readonly<{
    availableCashBefore: Money;
    projectedMarginBps: number | null;
    exactOwnerApprovalRequired: boolean;
  }>;
  approvalProposal?: Readonly<{
    kind: "owner_approval";
    enterpriseId: string;
    policyId: string;
    policyVersion: number;
    orderId: string;
    supplierId: string;
    serviceId: string;
    paymentMode: "immediate" | "deferred";
    requestedCost: Money;
    orderSpendToDate: Money;
    projectedOrderSpend: Money;
    estimatedRevenue: Money;
    estimatedCost: Money;
    violatedRules: readonly ControllerRule[];
  }>;
}>;

const timestamp = (value: number, label: string) => {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} must be a non-negative safe integer`);
};

function floorDivide(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  return numerator < 0n && numerator % denominator !== 0n ? quotient - 1n : quotient;
}

function assertFacts(policy: EnterprisePolicy, facts: ControllerFacts): void {
  if (!policy.id || !Number.isSafeInteger(policy.version) || policy.version < 1) throw new Error("invalid policy identity");
  timestamp(policy.expiresAt, "policy expiry");
  timestamp(facts.evaluatedAt, "evaluation time");
  if (!facts.enterpriseId || !facts.orderId || !facts.supplierId || !facts.serviceId) throw new Error("missing controller identity");
  const values = [
    policy.maximumPerOrder, policy.maximumCumulativeSpend, facts.estimatedRevenue,
    facts.estimatedCost, facts.orderSpendToDate, facts.requestedImmediateReservation,
    facts.cash, facts.reserves, facts.immediateReservations,
    facts.payables, facts.cumulativeSpend,
  ];
  for (const value of values) {
    assertSameAsset(money(policy.asset, policy.decimals, 0n), value);
    assertNonNegative(value);
  }
  if (!Number.isInteger(policy.minimumMarginBps) || policy.minimumMarginBps < 0 || policy.minimumMarginBps > 10_000) {
    throw new Error("minimum margin must be between 0 and 10000 basis points");
  }
  if (facts.paymentMode !== "immediate" && facts.paymentMode !== "deferred") throw new Error("invalid payment mode");
  const requiredReservation = facts.paymentMode === "immediate" ? facts.estimatedCost.atomicUnits : 0n;
  if (facts.requestedImmediateReservation.atomicUnits !== requiredReservation) {
    throw new Error("immediate reservation must exactly match immediate cost; deferred purchases reserve zero");
  }
}

/** Evaluate a proposed purchase against an immutable policy and explicit financial facts. */
export function evaluateEnterprisePolicy(policy: EnterprisePolicy, facts: ControllerFacts): ControllerDecision {
  assertFacts(policy, facts);
  const zero = money(policy.asset, policy.decimals, 0n);
  const cashHeadroom = facts.cash.atomicUnits - facts.reserves.atomicUnits - facts.immediateReservations.atomicUnits - facts.payables.atomicUnits;
  const availableCashBefore = money(policy.asset, policy.decimals, cashHeadroom);
  const rules: ControllerRule[] = [];
  if (facts.evaluatedAt >= policy.expiresAt) rules.push("POLICY_EXPIRED");
  if (!policy.approvedSuppliers.includes(facts.supplierId)) rules.push("UNAPPROVED_SUPPLIER");
  if (!policy.approvedServices.includes(facts.serviceId)) rules.push("UNAPPROVED_SERVICE");
  const projectedOrderSpend = facts.orderSpendToDate.atomicUnits + facts.estimatedCost.atomicUnits;
  const projectedCumulativeSpend = facts.cumulativeSpend.atomicUnits + facts.estimatedCost.atomicUnits;
  if (projectedOrderSpend > policy.maximumPerOrder.atomicUnits) rules.push("PER_ORDER_LIMIT");
  if (projectedCumulativeSpend > policy.maximumCumulativeSpend.atomicUnits) {
    rules.push("CUMULATIVE_SPEND_LIMIT");
  }

  let projectedMarginBps: number | null = null;
  const revenue = facts.estimatedRevenue.atomicUnits;
  const cost = facts.estimatedCost.atomicUnits;
  if (revenue === 0n) {
    if (cost > 0n) {
      projectedMarginBps = -10_000;
      rules.push("MARGIN_FLOOR");
    } else {
      projectedMarginBps = 10_000;
    }
  } else {
    const numerator = (revenue - cost) * 10_000n;
    const bps = floorDivide(numerator, revenue);
    projectedMarginBps = Number(bps > 10_000n ? 10_000n : bps < -10_000n ? -10_000n : bps);
    if (numerator < BigInt(policy.minimumMarginBps) * revenue) rules.push("MARGIN_FLOOR");
  }

  if (facts.paymentMode === "immediate" && cashHeadroom < facts.requestedImmediateReservation.atomicUnits) rules.push("INSUFFICIENT_AVAILABLE_CASH");
  const uniqueRules = [...new Set(rules)];
  const deny = uniqueRules.includes("POLICY_EXPIRED");
  const status = deny ? "deny" : uniqueRules.length ? "approval_required" : "allow";
  const action = Object.freeze({
    kind: "purchase" as const,
    orderId: facts.orderId,
    supplierId: facts.supplierId,
    serviceId: facts.serviceId,
    paymentMode: facts.paymentMode,
    amount: facts.estimatedCost,
    projectedOrderSpend: money(policy.asset, policy.decimals, projectedOrderSpend),
    projectedCumulativeSpend: money(policy.asset, policy.decimals, projectedCumulativeSpend),
  });
  const outcome = Object.freeze({
    availableCashBefore,
    projectedMarginBps,
    exactOwnerApprovalRequired: status === "approval_required",
  });
  const approvalProposal = status === "approval_required" ? Object.freeze({
    kind: "owner_approval" as const,
    enterpriseId: facts.enterpriseId,
    policyId: policy.id,
    policyVersion: policy.version,
    orderId: facts.orderId,
    supplierId: facts.supplierId,
    serviceId: facts.serviceId,
    paymentMode: facts.paymentMode,
    requestedCost: facts.estimatedCost,
    orderSpendToDate: facts.orderSpendToDate,
    projectedOrderSpend: action.projectedOrderSpend,
    estimatedRevenue: facts.estimatedRevenue,
    estimatedCost: facts.estimatedCost,
    violatedRules: Object.freeze([...uniqueRules]),
  }) : undefined;
  return Object.freeze({
    status,
    rules: Object.freeze(uniqueRules),
    policyId: policy.id,
    policyVersion: policy.version,
    input: Object.freeze({ ...facts }),
    action,
    outcome,
    ...(approvalProposal ? { approvalProposal } : {}),
  });
}
