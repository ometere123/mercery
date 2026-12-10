import { validateJournalEntry, type JournalEntry, type JournalLine } from "./ledger";
import { money, type Money } from "./money";

type Transfer = { from: string; to: string; amount: bigint };
type Obligation = { id: string; debtor: string; creditor: string; amount: bigint };
type Account = "vault_cash" | "wallet_cash" | "reserved_cash" | "restricted_escrow"
  | "receivable" | "payable" | "revenue" | "expense" | "forgiveness_gain" | "forgiveness_loss";
type Event =
  | { kind: "deposit" | "withdrawal"; vault: string; wallet: string; amount: bigint }
  | { kind: "fund" | "refund" | "milestone" | "completion"; orderId: string; payer: string; recipient: string; recipientIsVault?: boolean; amount: bigint }
  | { kind: "reserve" | "release" | "immediate" | "accept" | "direct" | "resolve"; obligation: Obligation; payment?: bigint }
  | { kind: "clear"; obligations: readonly Obligation[]; gross: bigint; residual: bigint };

/** Addresses must be canonical lowercase keys. The caller decodes the successful canonical receipt,
 * filters token logs by token address, and resolves contract state and batch calldata at that block.
 * Transfers here belong to this accounting action, not to other actions in the same receipt.
 */
export type AccountingAction = Event & {
  id: string; occurredAt: number; transfers: readonly Transfer[];
};
export type AccountingBalance = { entity: string; account: Account; reference?: string; units: bigint };

function key(entity: string, account: Account, reference = "") {
  return JSON.stringify([entity, account, reference]);
}

const creditNormal = new Set<Account>(["payable", "revenue", "forgiveness_gain"]);

/** Replay in canonical log order. Invalid actions are reported and never partially posted. */
export function reconcileAccounting(options: {
  asset: Pick<Money, "asset" | "decimals">;
  escrowAddress: string;
  actions: readonly AccountingAction[];
  opening?: readonly AccountingBalance[];
  observed?: readonly AccountingBalance[];
  expectedEventIds?: readonly string[];
}) {
  const balances = new Map<string, bigint>();
  for (const row of options.opening ?? []) {
    const id = key(row.entity, row.account, row.reference);
    if (balances.has(id)) throw new Error("duplicate opening balance");
    balances.set(id, row.units);
  }
  const entries: JournalEntry[] = [];
  const exceptions: { id: string; reason: string }[] = [];
  const seen = new Set<string>();
  const posted = new Set<string>();
  const recognized = new Set<string>();

  for (const action of options.actions) {
    try {
      if (!action.id || seen.has(action.id)) throw new Error("missing or duplicate event ID");
      seen.add(action.id);
      const lines = new Map<string, JournalLine[]>();
      const deltas = new Map<string, bigint>();
      const expected: Transfer[] = [];
      const line = (entity: string, account: Account, side: JournalLine["side"], amount: bigint, reference?: string) => {
        if (amount < 0n || !entity) throw new Error("invalid journal leg");
        if (!amount) return;
        const id = key(entity, account, reference);
        const delta = (side === "credit") === creditNormal.has(account) ? amount : -amount;
        deltas.set(id, (deltas.get(id) ?? 0n) + delta);
        const journal = lines.get(entity) ?? [];
        journal.push({ account, side, amount: money(options.asset.asset, options.asset.decimals, amount), memo: reference });
        lines.set(entity, journal);
      };
      const transfer = (from: string, to: string, amount: bigint) => {
        if (amount) expected.push({ from, to, amount });
      };
      const close = ({ id, debtor, creditor, amount }: Obligation) => {
        if (balances.get(key(debtor, "payable", id)) !== amount ||
            balances.get(key(creditor, "receivable", id)) !== amount) {
          throw new Error("settlement does not match the open obligation");
        }
        line(debtor, "payable", "debit", amount, id);
        line(creditor, "receivable", "credit", amount, id);
      };
      switch (action.kind) {
        case "deposit":
        case "withdrawal": {
          const { vault, wallet, amount } = action;
          const deposit = action.kind === "deposit";
          transfer(deposit ? wallet : vault, deposit ? vault : wallet, amount);
          line(vault, "vault_cash", deposit ? "debit" : "credit", amount);
          line(vault, "wallet_cash", deposit ? "credit" : "debit", amount, wallet);
          break;
        }
        case "fund":
        case "refund":
        case "milestone":
        case "completion": {
          const { payer, recipient, orderId, amount, kind } = action;
          if (!orderId) throw new Error("order ID required");
          if (kind === "fund" || kind === "refund") {
            const fund = kind === "fund";
            transfer(fund ? payer : options.escrowAddress, fund ? options.escrowAddress : payer, amount);
            line(payer, "restricted_escrow", fund ? "debit" : "credit", amount, orderId);
            line(payer, "wallet_cash", fund ? "credit" : "debit", amount);
          } else {
            transfer(options.escrowAddress, recipient, amount);
            line(payer, "expense", "debit", amount);
            line(payer, "restricted_escrow", "credit", amount, orderId);
            line(recipient, action.recipientIsVault ? "vault_cash" : "wallet_cash", "debit", amount);
            line(recipient, "revenue", "credit", amount);
          }
          break;
        }
        case "clear": {
          let gross = 0n;
          const net = new Map<string, bigint>();
          const ids = new Set<string>();
          for (const obligation of action.obligations) {
            const { id, debtor, creditor, amount } = obligation;
            if (!id || ids.has(id) || debtor === creditor || amount <= 0n) throw new Error("invalid batch obligation");
            ids.add(id);
            gross += amount;
            net.set(debtor, (net.get(debtor) ?? 0n) - amount);
            net.set(creditor, (net.get(creditor) ?? 0n) + amount);
            close(obligation);
          }
          const actualNet = new Map<string, bigint>();
          let residual = 0n;
          for (const { from, to, amount } of action.transfers) {
            if (amount <= 0n || (net.get(from) ?? 0n) >= 0n || (net.get(to) ?? 0n) <= 0n) throw new Error("invalid clearing transfer");
            actualNet.set(from, (actualNet.get(from) ?? 0n) - amount);
            actualNet.set(to, (actualNet.get(to) ?? 0n) + amount);
            residual += amount;
            transfer(from, to, amount);
          }
          if (!ids.size || gross !== action.gross || residual !== action.residual) throw new Error("clearing totals mismatch");
          for (const [entity, units] of net) {
            if ((actualNet.get(entity) ?? 0n) !== units) throw new Error("clearing cash mismatch");
            line(entity, "vault_cash", units < 0n ? "credit" : "debit", units < 0n ? -units : units);
          }
          break;
        }
        default: {
          const { obligation, kind } = action;
          const { id, debtor, creditor, amount } = obligation;
          if (!id || debtor === creditor || amount <= 0n) throw new Error("invalid obligation");
          if (kind === "reserve" || kind === "release") {
            line(debtor, "reserved_cash", kind === "reserve" ? "debit" : "credit", amount, id);
            line(debtor, "vault_cash", kind === "reserve" ? "credit" : "debit", amount);
          } else if (kind === "accept") {
            if (recognized.has(id) || balances.get(key(debtor, "payable", id))) throw new Error("obligation already recognized");
            line(debtor, "expense", "debit", amount);
            line(debtor, "payable", "credit", amount, id);
            line(creditor, "receivable", "debit", amount, id);
            line(creditor, "revenue", "credit", amount);
          } else {
            const payment = kind === "resolve" ? action.payment : amount;
            if (payment === undefined || payment < 0n || payment > amount) throw new Error("invalid resolution payment");
            transfer(debtor, creditor, payment);
            if (kind === "immediate") {
              line(debtor, "expense", "debit", amount);
              line(debtor, "reserved_cash", "credit", amount, id);
              line(creditor, "revenue", "credit", amount);
            } else {
              close(obligation);
              line(debtor, "vault_cash", "credit", payment);
              line(debtor, "forgiveness_gain", "credit", amount - payment);
              line(creditor, "forgiveness_loss", "debit", amount - payment);
            }
            line(creditor, "vault_cash", "debit", payment);
          }
        }
      }
      const signatures = (transfers: readonly Transfer[]) =>
        transfers.map(({ from, to, amount }) => JSON.stringify([from, to, amount.toString()])).sort();
      if (JSON.stringify(signatures(expected)) !== JSON.stringify(signatures(action.transfers))) {
        throw new Error("canonical token transfers mismatch");
      }
      for (const [id, delta] of deltas) {
        const [, account] = JSON.parse(id);
        // External wallets are cash counterparts, and may be outside the observed balance scope.
        if (account !== "wallet_cash" && (balances.get(id) ?? 0n) + delta < 0n) {
          throw new Error(`insufficient recorded ${account}`);
        }
      }
      const journals = [...lines].map(([enterpriseId, lines]) => ({
        id: JSON.stringify([action.id, enterpriseId]), enterpriseId,
        occurredAt: action.occurredAt, sourceEventId: action.id, lines,
      }));
      for (const journal of journals) validateJournalEntry(journal);
      for (const [id, delta] of deltas) balances.set(id, (balances.get(id) ?? 0n) + delta);
      if (action.kind === "accept") recognized.add(action.obligation.id);
      entries.push(...journals);
      posted.add(action.id);
    } catch (error) {
      exceptions.push({ id: action.id, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  for (const id of new Set(options.expectedEventIds)) {
    if (!posted.has(id)) exceptions.push({ id, reason: "expected event missing or unposted" });
  }
  for (const row of options.observed ?? []) {
    const id = key(row.entity, row.account, row.reference);
    const recorded = balances.get(id) ?? 0n;
    if (recorded !== row.units) exceptions.push({ id, reason: `recorded ${recorded}, observed ${row.units}` });
  }

  return {
    entries, exceptions,
    reconciled: exceptions.length === 0,
    balances: [...balances].map(([id, units]): AccountingBalance => {
      const [entity, account, reference] = JSON.parse(id);
      return { entity, account, reference: reference || undefined, units };
    }),
  };
}
