export type ClearingObligation = { id: string; debtor: string; creditor: string; amount: bigint };
export type NetPosition = { business: string; net: bigint };

export function deriveNetPositions(obligations: ClearingObligation[]): { gross: bigint; residual: bigint; positions: NetPosition[] } {
  const map = new Map<string, bigint>();
  let gross = 0n;
  for (const obligation of obligations) {
    if (obligation.amount <= 0n || obligation.debtor.toLowerCase() === obligation.creditor.toLowerCase()) throw new Error("invalid obligation");
    gross += obligation.amount;
    map.set(obligation.debtor, (map.get(obligation.debtor) ?? 0n) - obligation.amount);
    map.set(obligation.creditor, (map.get(obligation.creditor) ?? 0n) + obligation.amount);
  }
  const positions = [...map.entries()].sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase())).map(([business, net]) => ({ business, net }));
  const residual = positions.filter(p => p.net > 0n).reduce((sum, p) => sum + p.net, 0n);
  if (positions.reduce((sum, p) => sum + p.net, 0n) !== 0n) throw new Error("non-zero net positions");
  return { gross, residual, positions };
}

export function matchResidualTransfers(positions: NetPosition[]) {
  const debits = positions.filter(p => p.net < 0n).map(p => ({ business: p.business, remaining: -p.net }));
  const credits = positions.filter(p => p.net > 0n).map(p => ({ business: p.business, remaining: p.net }));
  const transfers: { from: string; to: string; amount: bigint }[] = [];
  let i = 0; let j = 0;
  while (i < debits.length && j < credits.length) {
    const amount = debits[i].remaining < credits[j].remaining ? debits[i].remaining : credits[j].remaining;
    transfers.push({ from: debits[i].business, to: credits[j].business, amount });
    debits[i].remaining -= amount; credits[j].remaining -= amount;
    if (debits[i].remaining === 0n) i++;
    if (credits[j].remaining === 0n) j++;
  }
  return transfers;
}

export function canonicalCsvRow(row: Record<string, unknown>) {
  const date = String(row.date ?? row.transaction_date ?? "").trim();
  const category = String(row.category ?? "Uncategorized").trim() || "Uncategorized";
  const description = String(row.description ?? "").trim();
  const amountText = String(row.amount ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`invalid date: ${date || "missing"}`);
  if (!/^-?\d+(\.\d{1,2})?$/.test(amountText)) throw new Error(`invalid amount: ${amountText || "missing"}`);
  const amountCents = Math.round(Number(amountText) * 100);
  if (!Number.isSafeInteger(amountCents)) throw new Error("amount exceeds safe range");
  return { date, category, description, amountCents };
}

export * from "./money";
export * from "./controller";
export * from "./decisions";
export * from "./ledger";

export * from "./reconciliation";
