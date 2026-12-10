// For a fixed payment order, fund each payer's shortfall immediately before
// its payment. This gives the minimum opening funding for that order because
// earlier receipts can be reused and future receipts cannot fund past payments.
export function minimumSequentialLiquidity(obligations, openingBalances = new Map()) {
  if (obligations.length > 8) throw new RangeError("Exact comparison supports up to eight obligations");
  let minimum;
  function search(remaining, balances, funding) {
    if (minimum !== undefined && funding >= minimum) return;
    if (remaining.length === 0) {
      minimum = funding;
      return;
    }
    remaining.forEach(({ debtor, creditor, amount }, index) => {
      const next = new Map(balances);
      const available = next.get(debtor) ?? 0n;
      const shortfall = amount > available ? amount - available : 0n;
      next.set(debtor, available + shortfall - amount);
      next.set(creditor, (next.get(creditor) ?? 0n) + amount);
      search(remaining.filter((_, candidate) => candidate !== index), next, funding + shortfall);
    });
  }
  search(obligations, openingBalances, 0n);
  return minimum;
}
