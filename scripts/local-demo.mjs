const obligations = [
  { id: "a-b", debtor: "A", creditor: "B", amount: 45000n },
  { id: "b-c", debtor: "B", creditor: "C", amount: 25000n },
  { id: "c-a", debtor: "C", creditor: "A", amount: 15000n }
];
const map = new Map(); let gross = 0n;
for (const x of obligations) { gross += x.amount; map.set(x.debtor, (map.get(x.debtor) ?? 0n) - x.amount); map.set(x.creditor, (map.get(x.creditor) ?? 0n) + x.amount); }
const positions = [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([business, net]) => ({ business, net }));
const result = { gross, residual: positions.filter(x => x.net > 0n).reduce((s, x) => s + x.net, 0n), positions };
const debits = positions.filter(x => x.net < 0n).map(x => ({ business: x.business, remaining: -x.net }));
const credits = positions.filter(x => x.net > 0n).map(x => ({ business: x.business, remaining: x.net }));
const transfers = []; let i = 0; let j = 0;
while (i < debits.length && j < credits.length) { const amount = debits[i].remaining < credits[j].remaining ? debits[i].remaining : credits[j].remaining; transfers.push({ from: debits[i].business, to: credits[j].business, amount }); debits[i].remaining -= amount; credits[j].remaining -= amount; if (!debits[i].remaining) i++; if (!credits[j].remaining) j++; }
console.log(JSON.stringify({ gross: result.gross.toString(), residual: result.residual.toString(), positions: result.positions.map(p => ({ ...p, net: p.net.toString() })), transfers: transfers.map(t => ({ ...t, amount: t.amount.toString() })) }, null, 2));

