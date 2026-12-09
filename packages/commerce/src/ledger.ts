import { assertNonNegative, assertSameAsset, money, type Money } from "./money";

export type JournalLine = Readonly<{ account: string; side: "debit" | "credit"; amount: Money; memo?: string }>;
export type JournalEntry = Readonly<{
  id: string;
  enterpriseId: string;
  occurredAt: number;
  sourceEventId: string;
  lines: readonly JournalLine[];
}>;

export function validateJournalEntry(entry: JournalEntry): Readonly<{ balanced: true; totals: Readonly<Record<string, Readonly<{ debit: bigint; credit: bigint }>>> }> {
  if (!entry.id || !entry.enterpriseId || !entry.sourceEventId || !Number.isSafeInteger(entry.occurredAt) || entry.occurredAt < 0) {
    throw new Error("invalid journal identity or timestamp");
  }
  if (entry.lines.length < 2) throw new Error("journal entry requires at least two lines");
  const totals = new Map<string, { debit: bigint; credit: bigint; decimals: number }>();
  for (const line of entry.lines) {
    if (!line.account.trim()) throw new Error("journal account is required");
    assertNonNegative(line.amount, "journal amount");
    if (line.amount.atomicUnits === 0n) throw new Error("journal amount must be positive");
    let total = totals.get(line.amount.asset);
    if (!total) {
      total = { debit: 0n, credit: 0n, decimals: line.amount.decimals };
      totals.set(line.amount.asset, total);
    }
    if (total.decimals !== line.amount.decimals) throw new Error("journal asset decimals mismatch");
    total[line.side] += line.amount.atomicUnits;
  }
  for (const [asset, total] of totals) {
    if (total.debit !== total.credit) throw new Error(`unbalanced journal for ${asset}`);
  }
  return {
    balanced: true,
    totals: Object.freeze(Object.fromEntries([...totals].map(([asset, total]) => [asset, Object.freeze({ debit: total.debit, credit: total.credit })]))),
  };
}

export type FinancialEventKind =
  | "cash_received" | "cash_paid" | "revenue_recognized" | "cost_recognized"
  | "reserve_increased" | "reserve_released" | "immediate_reserved" | "immediate_released"
  | "immediate_settled" | "payable_opened" | "payable_settled";

export type FinancialEvent = Readonly<{
  id: string;
  enterpriseId: string;
  occurredAt: number;
  kind: FinancialEventKind;
  amount: Money;
  orderId?: string;
  payableId?: string;
}>;

export type FinancialOpeningBalances = Readonly<{
  cash: Money;
  reserves: Money;
  immediateReservations: Money;
  payables: Money;
  /** Required when an opening commitment may be released or settled by later events. */
  immediateReservationsByOrder?: Readonly<Record<string, Money>>;
  /** Required when an opening payable may be settled by later events. */
  payablesById?: Readonly<Record<string, Money>>;
}>;

export type EnterpriseFinancialReport = Readonly<{
  enterpriseId: string;
  asset: string;
  decimals: number;
  asOf: number;
  cash: Money;
  reserves: Money;
  immediateReservations: Money;
  payables: Money;
  availableCash: Money;
  recognizedRevenue: Money;
  recognizedCosts: Money;
  netIncome: Money;
  cumulativeSpend: Money;
  cashReceived: Money;
  cashPaid: Money;
  eventCount: number;
}>;

const nonnegativeKinds = new Set<FinancialEventKind>([
  "cash_received", "cash_paid", "revenue_recognized", "cost_recognized", "reserve_increased",
  "reserve_released", "immediate_reserved", "immediate_released", "immediate_settled",
  "payable_opened", "payable_settled",
]);

/** Build an enterprise report from an explicit, ordered event stream and opening balances. */
export function buildEnterpriseFinancialReport(
  enterpriseId: string,
  opening: FinancialOpeningBalances,
  events: readonly FinancialEvent[],
  asOf: number,
): EnterpriseFinancialReport {
  if (!enterpriseId || !Number.isSafeInteger(asOf) || asOf < 0) throw new Error("invalid enterprise report identity");
  const asset = opening.cash.asset;
  const decimals = opening.cash.decimals;
  const balances = [opening.cash, opening.reserves, opening.immediateReservations, opening.payables];
  for (const balance of balances) {
    assertSameAsset(opening.cash, balance);
    assertNonNegative(balance, "opening balance");
  }
  const initialReservations = new Map<string, bigint>();
  let reservationTotal = 0n;
  for (const [orderId, amount] of Object.entries(opening.immediateReservationsByOrder ?? {})) {
    if (!orderId) throw new Error("opening reservation order id is required");
    assertSameAsset(opening.cash, amount);
    assertNonNegative(amount, "opening reservation");
    if (amount.atomicUnits === 0n) throw new Error("opening reservation must be positive");
    initialReservations.set(orderId, amount.atomicUnits);
    reservationTotal += amount.atomicUnits;
  }
  if (opening.immediateReservationsByOrder && reservationTotal !== opening.immediateReservations.atomicUnits) throw new Error("opening reservations do not reconcile to total");
  const initialPayables = new Map<string, bigint>();
  let payableTotal = 0n;
  for (const [payableId, amount] of Object.entries(opening.payablesById ?? {})) {
    if (!payableId) throw new Error("opening payable id is required");
    assertSameAsset(opening.cash, amount);
    assertNonNegative(amount, "opening payable");
    if (amount.atomicUnits === 0n) throw new Error("opening payable must be positive");
    initialPayables.set(payableId, amount.atomicUnits);
    payableTotal += amount.atomicUnits;
  }
  if (opening.payablesById && payableTotal !== opening.payables.atomicUnits) throw new Error("opening payables do not reconcile to total");
  let cash = opening.cash.atomicUnits;
  let reserves = opening.reserves.atomicUnits;
  let immediateReservations = opening.immediateReservations.atomicUnits;
  let payables = opening.payables.atomicUnits;
  let revenue = 0n;
  let costs = 0n;
  let cumulativeSpend = 0n;
  let cashReceived = 0n;
  let cashPaid = 0n;
  const seenEvents = new Set<string>();
  const reservations = initialReservations;
  const openPayables = initialPayables;
  let previousTime = -1;

  for (const event of events) {
    if (!event.id || !event.enterpriseId || !Number.isSafeInteger(event.occurredAt) || event.occurredAt < 0 || event.occurredAt > asOf) {
      throw new Error("invalid financial event identity or timestamp");
    }
    if (event.enterpriseId !== enterpriseId) throw new Error("cross-enterprise event");
    if (seenEvents.has(event.id)) throw new Error("duplicate financial event id");
    if (event.occurredAt < previousTime) throw new Error("financial events must be chronologically ordered");
    seenEvents.add(event.id);
    previousTime = event.occurredAt;
    if (!nonnegativeKinds.has(event.kind)) throw new Error("unknown financial event kind");
    assertSameAsset(opening.cash, event.amount);
    assertNonNegative(event.amount, "event amount");
    if (event.amount.atomicUnits === 0n) throw new Error("financial event amount must be positive");
    const amount = event.amount.atomicUnits;
    const requireOrder = () => {
      if (!event.orderId) throw new Error(`${event.kind} requires orderId`);
      return event.orderId;
    };
    switch (event.kind) {
      case "cash_received": cash += amount; cashReceived += amount; break;
      case "cash_paid":
        cash -= amount; cashPaid += amount;
        if (cash < 0n) throw new Error("cash balance cannot be negative");
        break;
      case "revenue_recognized": revenue += amount; break;
      case "cost_recognized": costs += amount; cumulativeSpend += amount; break;
      case "reserve_increased": reserves += amount; break;
      case "reserve_released":
        if (reserves < amount) throw new Error("reserve release exceeds reserve balance");
        reserves -= amount; break;
      case "immediate_reserved": {
        const orderId = requireOrder();
        if (reservations.has(orderId)) throw new Error("order already has an immediate reservation");
        reservations.set(orderId, amount); immediateReservations += amount; break;
      }
      case "immediate_released": {
        const orderId = requireOrder();
        const held = reservations.get(orderId) ?? 0n;
        if (held < amount) throw new Error("release exceeds order reservation");
        const remaining = held - amount;
        if (remaining === 0n) reservations.delete(orderId); else reservations.set(orderId, remaining);
        immediateReservations -= amount; break;
      }
      case "immediate_settled": {
        const orderId = requireOrder();
        const held = reservations.get(orderId) ?? 0n;
        if (held < amount) throw new Error("settlement exceeds order reservation");
        if (cash < amount) throw new Error("cash balance cannot cover immediate settlement");
        const remaining = held - amount;
        if (remaining === 0n) reservations.delete(orderId); else reservations.set(orderId, remaining);
        immediateReservations -= amount; cash -= amount; cashPaid += amount; break;
      }
      case "payable_opened": {
        if (!event.payableId) throw new Error("payable_opened requires payableId");
        if (openPayables.has(event.payableId)) throw new Error("duplicate payable id");
        openPayables.set(event.payableId, amount); payables += amount; break;
      }
      case "payable_settled": {
        if (!event.payableId) throw new Error("payable_settled requires payableId");
        const open = openPayables.get(event.payableId) ?? 0n;
        if (open < amount) throw new Error("settlement exceeds open payable");
        if (cash < amount) throw new Error("cash balance cannot cover payable settlement");
        const remaining = open - amount;
        if (remaining === 0n) openPayables.delete(event.payableId); else openPayables.set(event.payableId, remaining);
        payables -= amount; cash -= amount; cashPaid += amount; break;
      }
    }
  }
  const available = cash - reserves - immediateReservations - payables;
  return Object.freeze({
    enterpriseId, asset, decimals, asOf,
    cash: money(asset, decimals, cash),
    reserves: money(asset, decimals, reserves),
    immediateReservations: money(asset, decimals, immediateReservations),
    payables: money(asset, decimals, payables),
    availableCash: money(asset, decimals, available),
    recognizedRevenue: money(asset, decimals, revenue),
    recognizedCosts: money(asset, decimals, costs),
    netIncome: money(asset, decimals, revenue - costs),
    cumulativeSpend: money(asset, decimals, cumulativeSpend),
    cashReceived: money(asset, decimals, cashReceived),
    cashPaid: money(asset, decimals, cashPaid),
    eventCount: events.length,
  });
}
