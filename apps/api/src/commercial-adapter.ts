import { enqueueCommercialRun, type CommercialPorts, type Stage } from "./commercial-workflow";
import { keccak256, stringToHex } from "viem";

type Terms = { expiresAt: number; maximumUnits: string; maximumCumulativeUnits?: string; minimumMarginBps: number; suppliers: string[] };
type Order = { owner: string; businessId: string; input: string; active: boolean; revenue: bigint; assuranceInput?: string };
export type CommercialChain = {
  order(id: string): Promise<Order | null>;
  treasury(id: string): Promise<{ cash: bigint; pending: bigint; payable: bigint; reserves: bigint; cumulativeSpend: bigint; orderSpendToDate: bigint }>;
};
type AdapterErrorCode = "invalid_terms" | "order_unavailable" | "owner_required" | "terms_conflict";
export class CommercialEnrollmentError extends Error {
  constructor(public readonly code: AdapterErrorCode) { super(code); }
}

export async function enrollOwnerRun(db: D1Database, chain: CommercialChain, orderId: string, wallet: string, body: unknown, now: number) {
  const terms = body as Partial<Terms> | null;
  if (!terms || !Number.isSafeInteger(terms.expiresAt) || terms.expiresAt! <= now ||
      terms.expiresAt! > now + 86400 || typeof terms.maximumUnits !== "string" ||
      !/^[1-9][0-9]{0,17}$/.test(terms.maximumUnits) ||
      (terms.maximumCumulativeUnits !== undefined && (typeof terms.maximumCumulativeUnits !== "string" || !/^[1-9][0-9]{0,17}$/.test(terms.maximumCumulativeUnits))) ||
      !Number.isInteger(terms.minimumMarginBps) ||
      terms.minimumMarginBps! < 0 || terms.minimumMarginBps! > 10000 ||
      !Array.isArray(terms.suppliers) || !terms.suppliers.length || terms.suppliers.length > 20 ||
      terms.suppliers.some(id => typeof id !== "string" || !/^[1-9][0-9]{0,15}$/.test(id))) {
    throw new CommercialEnrollmentError("invalid_terms");
  }
  const order = await chain.order(orderId);
  if (!order) throw new CommercialEnrollmentError("order_unavailable");
  if (order.owner.toLowerCase() !== wallet.toLowerCase()) throw new CommercialEnrollmentError("owner_required");
  if (!order.active) throw new CommercialEnrollmentError("order_unavailable");
  const serialized = JSON.stringify({
    expiresAt: terms.expiresAt, maximumUnits: terms.maximumUnits,
    maximumCumulativeUnits: terms.maximumCumulativeUnits ?? terms.maximumUnits, minimumMarginBps: terms.minimumMarginBps,
    suppliers: [...new Set(terms.suppliers)].sort()
  });
  await db.prepare(`INSERT INTO commercial_enrollments(order_id,owner_address,terms_json) VALUES(?,?,?)
    ON CONFLICT(order_id) DO NOTHING`).bind(orderId, wallet.toLowerCase(), serialized).run();
  const saved = await db.prepare("SELECT owner_address,terms_json FROM commercial_enrollments WHERE order_id=?")
    .bind(orderId).first<{ owner_address: string; terms_json: string }>();
  if (saved?.terms_json !== serialized || saved.owner_address !== wallet.toLowerCase()) {
    throw new CommercialEnrollmentError("terms_conflict");
  }
  await enqueueCommercialRun(db, orderId, order.businessId, order.input, now);
  return { orderId, businessId: order.businessId, enrolled: true };
}

export type ProcurementDriver = Pick<CommercialPorts, "quotes" | "advance">;
const services: Record<Stage, string> = {
  normalization: "normalize-csv", analytics: "operating-report", assurance: "assurance-check"
};

export function commercialPorts(db: D1Database, chain: CommercialChain, driver: ProcurementDriver, token: string): CommercialPorts {
  const observation = (id: string, facts: string, exception: string | null) => db.prepare(`INSERT INTO commercial_observations
    (order_id,observed_at,facts_json,exception) VALUES(?,?,?,?)
    ON CONFLICT(order_id) DO UPDATE SET observed_at=excluded.observed_at,
      facts_json=CASE WHEN excluded.exception IS NULL THEN excluded.facts_json ELSE commercial_observations.facts_json END,
      exception=COALESCE(excluded.exception,commercial_observations.exception)`)
    .bind(id, Math.floor(Date.now() / 1000), facts, exception).run();
  return {
    async funding(run, now) {
      const [order, enrollment] = await Promise.all([
        chain.order(run.order_id),
        db.prepare("SELECT owner_address,terms_json FROM commercial_enrollments WHERE order_id=?")
          .bind(run.order_id).first<{ owner_address: string; terms_json: string }>()
      ]);
      return { active: Boolean(order?.active && order.businessId === run.business_id &&
        order.owner.toLowerCase() === enrollment?.owner_address &&
        (JSON.parse(enrollment.terms_json) as Terms).expiresAt > now), revenue: order?.revenue ?? 0n };
    },
    async quotes(run, stage, input) {
      return (await driver.quotes(run, stage, input)).filter(quote => quote.serviceId === services[stage]);
    },
    async facts(run) {
      const [row, treasury] = await Promise.all([
        db.prepare("SELECT terms_json FROM commercial_enrollments WHERE order_id=?")
          .bind(run.order_id).first<{ terms_json: string }>(), chain.treasury(run.business_id)
      ]);
      if (!row) throw new Error("commercial_enrollment_missing");
      const terms = JSON.parse(row.terms_json) as Terms;
      if (typeof terms.maximumCumulativeUnits !== "string" || !/^[1-9][0-9]{0,17}$/.test(terms.maximumCumulativeUnits)) {
        throw new Error("commercial_policy_cumulative_limit_unverified");
      }
      if (![treasury.cash, treasury.pending, treasury.payable, treasury.reserves, treasury.orderSpendToDate, treasury.cumulativeSpend]
        .every(value => typeof value === "bigint" && value >= 0n)) throw new Error("commercial_treasury_facts_unverified");
      const money = (atomicUnits: bigint) => ({ asset: token, decimals: 6, atomicUnits });
      const maximum = money(BigInt(terms.maximumUnits));
      return {
        policy: { id: keccak256(stringToHex(row.terms_json)), version: 1, asset: token, decimals: 6,
          expiresAt: terms.expiresAt, minimumMarginBps: terms.minimumMarginBps, maximumPerOrder: maximum,
          maximumCumulativeSpend: money(BigInt(terms.maximumCumulativeUnits)), approvedSuppliers: terms.suppliers, approvedServices: Object.values(services) },
        facts: { cash: money(treasury.cash), reserves: money(treasury.reserves), immediateReservations: money(treasury.pending),
          payables: money(treasury.payable), orderSpendToDate: money(treasury.orderSpendToDate), cumulativeSpend: money(treasury.cumulativeSpend) }
      };
    },
    advance: driver.advance,
    async monitor(run) {
      const { cash, pending, payable } = await chain.treasury(run.business_id);
      await observation(run.order_id, JSON.stringify({ cash: String(cash), pending: String(pending), payable: String(payable) }), null);
    },
    async escalate(run, reason) { await observation(run.order_id, "{}", reason); }
  };
}

export async function getOwnerRunStatus(db: D1Database, orderId: string, wallet: string) {
  const row = await db.prepare(`SELECT r.business_id,r.state_json,r.revision,r.next_run,o.observed_at,o.facts_json,o.exception
    FROM commercial_runs r JOIN commercial_enrollments e ON e.order_id=r.order_id
    LEFT JOIN commercial_observations o ON o.order_id=r.order_id
    WHERE r.order_id=? AND e.owner_address=?`)
    .bind(orderId, wallet.toLowerCase()).first<{
      business_id: string; state_json: string; revision: number; next_run: number;
      observed_at: number | null; facts_json: string | null; exception: string | null;
    }>();
  if (!row) return null;
  const state = JSON.parse(row.state_json) as import("./commercial-workflow").Checkpoint;
  return {
    orderId, businessId: row.business_id, revision: row.revision, nextRun: row.next_run,
    completedStages: state.results.length, purchaseId: state.intent?.id ?? null,
    exception: state.blocked ?? row.exception,
    observedAt: row.observed_at, treasury: row.facts_json ? JSON.parse(row.facts_json) : null
  };
}
