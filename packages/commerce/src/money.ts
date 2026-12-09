/** Exact token amounts. `atomicUnits` is always the smallest indivisible unit. */
export type Money = Readonly<{
  asset: string;
  decimals: number;
  atomicUnits: bigint;
}>;

const ASSET = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

export function money(asset: string, decimals: number, atomicUnits: bigint): Money {
  if (!ASSET.test(asset)) throw new Error("invalid asset identifier");
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error("invalid asset decimals");
  if (typeof atomicUnits !== "bigint") throw new Error("money must use bigint atomic units");
  return Object.freeze({ asset, decimals, atomicUnits });
}

export function parseMoney(asset: string, decimals: number, amount: string): Money {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) throw new Error("invalid asset decimals");
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?$/.exec(amount.trim());
  if (!match) throw new Error("invalid decimal amount");
  const fraction = match[3] ?? "";
  if (fraction.length > decimals) throw new Error("amount exceeds asset precision");
  const scale = 10n ** BigInt(decimals);
  const fractionalUnits = fraction ? BigInt(fraction.padEnd(decimals, "0")) : 0n;
  const absolute = BigInt(match[2]) * scale + fractionalUnits;
  return money(asset, decimals, match[1] === "-" ? -absolute : absolute);
}

export function formatMoney(value: Money): string {
  const { atomicUnits, decimals } = money(value.asset, value.decimals, value.atomicUnits);
  const sign = atomicUnits < 0n ? "-" : "";
  const absolute = atomicUnits < 0n ? -atomicUnits : atomicUnits;
  if (decimals === 0) return `${sign}${absolute}`;
  const scale = 10n ** BigInt(decimals);
  const whole = absolute / scale;
  const fraction = (absolute % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}

export function addMoney(a: Money, b: Money): Money {
  assertSameAsset(a, b);
  return money(a.asset, a.decimals, a.atomicUnits + b.atomicUnits);
}

export function subtractMoney(a: Money, b: Money): Money {
  assertSameAsset(a, b);
  return money(a.asset, a.decimals, a.atomicUnits - b.atomicUnits);
}

export function compareMoney(a: Money, b: Money): -1 | 0 | 1 {
  assertSameAsset(a, b);
  return a.atomicUnits < b.atomicUnits ? -1 : a.atomicUnits > b.atomicUnits ? 1 : 0;
}

export function assertSameAsset(a: Money, b: Money): void {
  if (a.asset !== b.asset || a.decimals !== b.decimals) throw new Error("money asset or decimals mismatch");
}

export function assertNonNegative(value: Money, label = "amount"): void {
  if (value.atomicUnits < 0n) throw new Error(`${label} must not be negative`);
}
