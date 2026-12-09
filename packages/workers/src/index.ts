import { canonicalCsvRow } from "@mercery/commerce";

export type ReportResult = {
  version: string;
  inputDigest: string;
  outputDigest: string;
  rowCount: number;
  duplicateRowsRemoved: number;
  totalsByCategory: Record<string, number>;
  totalCents: number;
  anomalies: { kind: string; detail: string }[];
  rows: { date: string; category: string; description: string; amountCents: number }[];
  html: string;
};

const sha256 = async (value: string) => {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
};

export async function runOperatingReport(input: string, inputType: "csv" | "json" = "csv"): Promise<ReportResult> {
  if (input.length > 2_000_000) throw new Error("input exceeds 2 MB limit");
  const rawRows: Record<string, unknown>[] = inputType === "json" ? JSON.parse(input) : parseCsv(input);
  if (!Array.isArray(rawRows) || rawRows.length === 0 || rawRows.length > 10_000) throw new Error("expected 1–10,000 rows");
  const rows = rawRows.map(canonicalCsvRow);
  const seen = new Set<string>();
  const unique = rows.filter(row => { const key = JSON.stringify(row); if (seen.has(key)) return false; seen.add(key); return true; });
  const totalsByCategory: Record<string, number> = {};
  let totalCents = 0;
  for (const row of unique) { totalsByCategory[row.category] = (totalsByCategory[row.category] ?? 0) + row.amountCents; totalCents += row.amountCents; }
  const anomalies: { kind: string; detail: string }[] = [];
  for (const [category, cents] of Object.entries(totalsByCategory)) if (Math.abs(cents) > 100_000_00) anomalies.push({ kind: "high_category_total", detail: `${category} exceeds 100,000.00` });
  const inputDigest = await sha256(input);
  const payload = JSON.stringify({ version: "report-1.0.0", rows: unique, totalsByCategory, totalCents, anomalies });
  const outputDigest = await sha256(payload);
  const html = `<!doctype html><meta charset="utf-8"><title>MERCERY operating report</title><style>body{font:16px system-ui;max-width:900px;margin:40px auto;padding:0 18px;color:#15232c}table{border-collapse:collapse;width:100%}td,th{padding:8px;border-bottom:1px solid #d8e0e4;text-align:left}.metric{display:inline-block;padding:14px;background:#edf5f2;margin:4px;border-radius:12px}</style><h1>Operating report</h1><p>Deterministic service version report-1.0.0</p><div class="metric"><strong>${unique.length}</strong><br>unique rows</div><div class="metric"><strong>${(totalCents / 100).toFixed(2)}</strong><br>total</div><h2>Category totals</h2><table><tr><th>Category</th><th>Amount</th></tr>${Object.entries(totalsByCategory).map(([k,v])=>`<tr><td>${escapeHtml(k)}</td><td>${(v/100).toFixed(2)}</td></tr>`).join("")}</table><h2>Integrity</h2><p>Input ${inputDigest}<br>Output ${outputDigest}</p>`;
  return { version: "report-1.0.0", inputDigest, outputDigest, rowCount: unique.length, duplicateRowsRemoved: rows.length - unique.length, totalsByCategory, totalCents, anomalies, rows: unique, html };
}

function parseCsv(csv: string): Record<string, unknown>[] {
  const lines = csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  if (lines.length < 2) throw new Error("CSV requires a header and one row");
  const headers = splitCsvLine(lines[0]).map(h => h.trim().toLowerCase());
  return lines.slice(1).filter(Boolean).map(line => { const values = splitCsvLine(line); const row: Record<string, unknown> = {}; headers.forEach((h, i) => row[h] = values[i] ?? ""); return row; });
}

function splitCsvLine(line: string) { const result: string[] = []; let current = ""; let quoted = false; for (let i = 0; i < line.length; i++) { const char = line[i]; if (char === '"') { if (quoted && line[i + 1] === '"') { current += '"'; i++; } else quoted = !quoted; } else if (char === "," && !quoted) { result.push(current); current = ""; } else current += char; } result.push(current); return result; }
function escapeHtml(value: string) { return value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char] ?? char)); }

