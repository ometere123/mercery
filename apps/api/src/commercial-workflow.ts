import { evaluateEnterprisePolicy, type ControllerFacts, type EnterprisePolicy } from "@mercery/commerce";

export const stages = ["normalization", "analytics", "assurance"] as const;
export type Stage = typeof stages[number];
type Quote = {
  id: string;
  purchaseId?: string;
  supplierId: string;
  serviceId: string;
  amount: bigint;
  expiresAt: number;
  mode: ControllerFacts["paymentMode"];
};
type Intent = {
  id: string;
  quoteId: string;
  supplierId: string;
  serviceId: string;
  amount: string;
  mode: Quote["mode"];
};
type Result = { artifact: string; settledCost: string; nextInput?: string };
export type Checkpoint = {
  input: string;
  results: Result[];
  intent?: Intent;
  blocked?: string;
};
type Run = { order_id: string; business_id: string; state_json: string; revision: number };

export interface CommercialPorts {
  /** Scheduled reconciliation can force read-only advancement even when funding is active. */
  reconcileOnly?: boolean;
  funding(run: Run, now: number): Promise<{ active: boolean; revenue: bigint }>;
  quotes(run: Run, stage: Stage, input: string): Promise<Quote[]>;
  facts(run: Run, quote: Quote): Promise<{
    policy: EnterprisePolicy;
    facts: Omit<ControllerFacts, "enterpriseId" | "evaluatedAt" | "orderId" | "supplierId" |
      "serviceId" | "paymentMode" | "estimatedRevenue" | "estimatedCost" | "requestedImmediateReservation">;
  }>;
  // Reconcile canonical state first. Any broadcast must use this exact identity.
  advance(run: Run, intent: Intent, input: string, options: { reconcileOnly: boolean; now: number }): Promise<
    { status: "pending" } | { status: "failed"; reason: string } | { status: "complete"; artifact: string; cost: bigint }
  >;
  // Idempotent per order and reason. Records an escalation for owner review.
  escalate(run: Run, reason: string): Promise<void>;
  // Read-only financial monitoring, including while waiting on procurement.
  monitor(run: Run): Promise<void>;
}

export async function stepCommercialRun(run: Run, state: Checkpoint, ports: CommercialPorts, now: number): Promise<Checkpoint> {
  await ports.monitor(run);
  if (state.blocked || state.results.length === stages.length) return state;
  const funding = await ports.funding(run, now);
  const input = state.results.at(-1)?.nextInput ?? state.results.at(-1)?.artifact ?? state.input;
  const block = async (reason: string) => {
    await ports.escalate(run, reason);
    return { ...state, blocked: reason };
  };
  if (state.intent) {
    const result = await ports.advance(run, state.intent, input, { reconcileOnly: ports.reconcileOnly === true || !funding.active, now });
    if (result.status === "failed") return block(result.reason);
    if (result.status === "pending") return state;
    if (result.cost !== BigInt(state.intent.amount) || !result.artifact) return block("supplier_result_mismatch");
    return { input: state.input, results: [...state.results, { artifact: result.artifact, settledCost: result.cost.toString() }] };
  }
  if (!funding.active) return block("customer_funding_inactive");
  const stage = stages[state.results.length];
  const quotes = (await ports.quotes(run, stage, input))
    .filter(quote => quote.expiresAt > now && quote.amount > 0n)
    .sort((a, b) => a.amount === b.amount ? (a.id < b.id ? -1 : Number(a.id > b.id)) : a.amount < b.amount ? -1 : 1);
  const observedCost = state.results.reduce((total, result) => total + BigInt(result.settledCost), 0n);
  if (!quotes.length) return state;
  for (const quote of quotes) {
    const { policy, facts } = await ports.facts(run, quote);
    const amount = (atomicUnits: bigint) => ({ asset: policy.asset, decimals: policy.decimals, atomicUnits });
    const decision = evaluateEnterprisePolicy(policy, {
      ...facts, enterpriseId: run.business_id, orderId: run.order_id, evaluatedAt: now,
      supplierId: quote.supplierId, serviceId: quote.serviceId, paymentMode: quote.mode,
      estimatedRevenue: amount(funding.revenue), estimatedCost: amount(quote.amount),
      orderSpendToDate: amount(observedCost > facts.orderSpendToDate.atomicUnits
        ? observedCost : facts.orderSpendToDate.atomicUnits),
      requestedImmediateReservation: amount(quote.mode === "immediate" ? quote.amount : 0n)
    });
    if (decision.status !== "allow") continue;
    return { ...state, intent: {
      id: quote.purchaseId ?? crypto.randomUUID(), quoteId: quote.id, supplierId: quote.supplierId,
      serviceId: quote.serviceId, amount: quote.amount.toString(), mode: quote.mode
    } };
  }
  return block(quotes.length ? "owner_approval_required" : "verified_supplier_quote_unavailable");
}

export async function checkpointCommercialRun(
  db: D1Database, orderId: string, ports: CommercialPorts, now: number, force = false
): Promise<boolean> {
  const lease = crypto.randomUUID();
  const run = await db.prepare(`UPDATE commercial_runs SET lease_token=?, lease_until=?
    WHERE order_id=? AND (next_run<=? OR ?=1) AND lease_until<=? RETURNING order_id,business_id,state_json,revision`)
    .bind(lease, now + 120, orderId, now, force ? 1 : 0, now).first<Run>();
  if (!run) return false;
  // Failed attempts leave the checkpoint intact and become eligible when the lease expires.
  const state = await stepCommercialRun(run, JSON.parse(run.state_json) as Checkpoint, ports, now);
  const saved = await db.prepare(`UPDATE commercial_runs SET state_json=?, revision=revision+1,
    lease_token=NULL, lease_until=0, next_run=? WHERE order_id=? AND revision=? AND lease_token=?`)
    .bind(JSON.stringify(state), now + 60, orderId, run.revision, lease).run();
  return saved.meta.changes === 1;
}

// The caller must authorize the business and verify that it provides this order.
export async function enqueueCommercialRun(
  db: D1Database, orderId: string, businessId: string, input: string, now: number
): Promise<boolean> {
  const result = await db.prepare(`INSERT INTO commercial_runs(order_id,business_id,state_json,next_run)
    SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM service_job_funding WHERE order_id=?)
    ON CONFLICT(order_id) DO NOTHING`)
    .bind(orderId, businessId, JSON.stringify({ input, results: [] }), now, orderId).run();
  return result.meta.changes === 1;
}

export async function tickCommercialRuns(db: D1Database, ports: CommercialPorts, now: number) {
  const due = await db.prepare(`SELECT order_id FROM commercial_runs
    WHERE next_run<=? AND lease_until<=? ORDER BY next_run,order_id LIMIT 10`)
    .bind(now, now).all<{ order_id: string }>();
  const outcomes: { orderId: string; status: "saved" | "busy" | "retry" }[] = [];
  for (const { order_id: orderId } of due.results) {
    try {
      const saved = await checkpointCommercialRun(db, orderId, ports, now);
      outcomes.push({ orderId, status: saved ? "saved" : "busy" });
    } catch {
      outcomes.push({ orderId, status: "retry" });
    }
  }
  return outcomes;
}
