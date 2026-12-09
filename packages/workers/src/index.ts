export const SERVICE_VERSIONS = {
  normalization: "normalization-1.0.0",
  analytics: "report-1.0.0",
  assurance: "assurance-1.0.0",
} as const;

export const WORKER_INPUT_LIMITS = {
  bytes: 2_000_000,
  rows: 10_000,
  csvColumns: 32,
  fieldCharacters: 4_096,
  artifactBytes: 8_000_000,
} as const;

export type ServiceArtifact = {
  name: string;
  mediaType: string;
  sha256: string;
  content: string;
};

export type ServiceMetadata = {
  id: "normalization" | "analytics" | "assurance";
  version: string;
  inputDigest: string;
  outputDigest: string;
};

export type ServiceEnvelope = {
  service: ServiceMetadata;
  artifacts: ServiceArtifact[];
};

export type NormalizedRow = {
  date: string;
  category: string;
  description: string;
  amountCents: number;
};

export type NormalizationResult = ServiceEnvelope & {
  version: string;
  inputDigest: string;
  outputDigest: string;
  rowCount: number;
  duplicateRowsRemoved: number;
  rows: NormalizedRow[];
  outputCsv: string;
};

export type ReportResult = ServiceEnvelope & {
  version: string;
  inputDigest: string;
  outputDigest: string;
  rowCount: number;
  duplicateRowsRemoved: number;
  totalsByCategory: Record<string, number>;
  totalCents: number;
  anomalies: { kind: string; detail: string }[];
  rows: NormalizedRow[];
  html: string;
};

export type AssuranceFinding = {
  code: string;
  transactionId: string;
  detail: string;
};

export type AssuranceResult = ServiceEnvelope & {
  version: string;
  inputDigest: string;
  outputDigest: string;
  verdict: "pass" | "review";
  transactionCount: number;
  checkedTransferCount: number;
  checkedJournalCount: number;
  checkedBalanceEffectCount: number;
  findings: AssuranceFinding[];
  summary: {
    successfulReceiptCount: number;
    tokenEventMatchedCount: number;
    balancedJournalCount: number;
    matchedBalanceEffectCount: number;
  };
};

type ArtifactInput = { name: string; mediaType: string; content: string };

const sha256 = async (value: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
};

function checkInputSize(input: string) {
  if (new TextEncoder().encode(input).byteLength > WORKER_INPUT_LIMITS.bytes) {
    throw new Error("input exceeds 2 MB limit");
  }
}

function parseInputRows(input: string, inputType: "csv" | "json"): Record<string, unknown>[] {
  checkInputSize(input);
  let rows: unknown;
  if (inputType === "json") {
    try { rows = JSON.parse(input); } catch { throw new Error("invalid JSON input"); }
    if (!Array.isArray(rows) && rows && typeof rows === "object") {
      const object = rows as Record<string, unknown>;
      rows = object.rows ?? object.transactions;
    }
    if (!Array.isArray(rows)) throw new Error("JSON input must be an array or contain a rows array");
  } else if (inputType === "csv") {
    rows = parseCsv(input);
  } else {
    throw new Error("inputType must be csv or json");
  }
  const records = rows as unknown[];
  if (records.length === 0 || records.length > WORKER_INPUT_LIMITS.rows) throw new Error("expected 1–10,000 rows");
  return records.map((row, index) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`row ${index + 1} must be an object`);
    const entries = Object.entries(row as Record<string, unknown>);
    if (entries.length > WORKER_INPUT_LIMITS.csvColumns) throw new Error(`row ${index + 1} has too many fields`);
    for (const [key, value] of entries) {
      if (key.length > 128 || (typeof value === "string" && value.length > WORKER_INPUT_LIMITS.fieldCharacters)) {
        throw new Error(`row ${index + 1} contains an oversized field`);
      }
      if (value !== null && typeof value === "object") throw new Error(`row ${index + 1} fields must be scalar values`);
    }
    return row as Record<string, unknown>;
  });
}

function parseCsv(input: string): Record<string, unknown>[] {
  const csv = input.replace(/^\uFEFF/, "");
  const matrix: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (quoted) {
      if (char === '"') {
        if (csv[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closedQuote = true; }
      } else field += char;
    } else if (char === ",") {
      row.push(field); field = ""; closedQuote = false;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && csv[i + 1] === "\n") i++;
      row.push(field); field = ""; closedQuote = false;
      if (!(row.length === 1 && row[0] === "")) matrix.push(row);
      row = [];
      if (matrix.length > WORKER_INPUT_LIMITS.rows + 1) throw new Error("expected 1–10,000 rows");
    } else if (char === '"') {
      if (field.length !== 0 || closedQuote) throw new Error("invalid CSV quote placement");
      quoted = true;
    } else {
      if (closedQuote) throw new Error("unexpected character after quoted CSV field");
      field += char;
    }
    if (field.length > WORKER_INPUT_LIMITS.fieldCharacters) throw new Error("CSV field exceeds 4,096 character limit");
    if (row.length >= WORKER_INPUT_LIMITS.csvColumns) throw new Error("CSV exceeds 32 columns");
  }
  if (quoted) throw new Error("unterminated quoted CSV field");
  if (field || row.length) { row.push(field); matrix.push(row); }
  if (matrix.length < 2) throw new Error("CSV requires a header and one row");
  const headers = matrix[0].map(header => header.trim().toLowerCase());
  if (headers.some(header => !header) || new Set(headers).size !== headers.length) throw new Error("CSV headers must be nonempty and unique");
  if (headers.length > WORKER_INPUT_LIMITS.csvColumns) throw new Error("CSV exceeds 32 columns");
  return matrix.slice(1).map((values, index) => {
    if (values.length > headers.length) throw new Error(`CSV row ${index + 2} has too many columns`);
    const record: Record<string, unknown> = {};
    headers.forEach((header, i) => { record[header] = values[i] ?? ""; });
    return record;
  });
}

function normalizeRows(rawRows: Record<string, unknown>[]) {
  const normalized = rawRows.map((row, index) => {
    let item: NormalizedRow;
    try { item = canonicalLedgerRow(row); } catch (error) {
      throw new Error(`row ${index + 1}: ${error instanceof Error ? error.message : "invalid row"}`);
    }
    if (!isRealDate(item.date)) throw new Error(`row ${index + 1}: invalid calendar date ${item.date}`);
    const category = item.category.replace(/\s+/g, " ");
    const description = item.description.replace(/\s+/g, " ");
    if (category.length > 120) throw new Error(`row ${index + 1}: category exceeds 120 characters`);
    if (description.length > 2_000) throw new Error(`row ${index + 1}: description exceeds 2,000 characters`);
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(category + description)) throw new Error(`row ${index + 1}: text contains control characters`);
    return { ...item, category: category || "Uncategorized", description };
  });
  const seen = new Set<string>();
  const unique = normalized.filter(item => {
    const key = JSON.stringify(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { rows: unique, duplicateRowsRemoved: normalized.length - unique.length };
}

function canonicalLedgerRow(row: Record<string, unknown>): NormalizedRow {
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

function isRealDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function csvCell(value: string | number) {
  const string = String(value);
  return /[",\r\n]/.test(string) ? `"${string.replace(/"/g, '""')}"` : string;
}

function rowsToCsv(rows: NormalizedRow[]) {
  return ["date,category,description,amount_cents", ...rows.map(row => [row.date, row.category, row.description, row.amountCents].map(csvCell).join(","))].join("\n") + "\n";
}

async function envelope<T extends Record<string, unknown>>(
  id: ServiceMetadata["id"], version: string, input: string, core: T, artifactInputs: ArtifactInput[],
) {
  const inputDigest = await sha256(input);
  const artifacts: ServiceArtifact[] = await Promise.all(artifactInputs.map(async artifact => ({
    ...artifact,
    sha256: await sha256(artifact.content),
  })));
  const artifactBytes = artifacts.reduce((total, artifact) => total + new TextEncoder().encode(artifact.content).byteLength, 0);
  if (artifactBytes > WORKER_INPUT_LIMITS.artifactBytes) throw new Error("generated artifacts exceed 8 MB limit");
  const outputDigest = await sha256(JSON.stringify({ service: id, version, result: core, artifacts: artifacts.map(({ name, mediaType, sha256: digest }) => ({ name, mediaType, sha256: digest })) }));
  return {
    inputDigest,
    outputDigest,
    service: { id, version, inputDigest, outputDigest },
    artifacts,
  };
}

/** Convert bounded CSV or JSON rows into deduplicated canonical ledger rows and a downloadable CSV artifact. */
export async function runNormalization(input: string, inputType: "csv" | "json" = "csv"): Promise<NormalizationResult> {
  const rawRows = parseInputRows(input, inputType);
  const normalized = normalizeRows(rawRows);
  const outputCsv = rowsToCsv(normalized.rows);
  const core = { rowCount: normalized.rows.length, duplicateRowsRemoved: normalized.duplicateRowsRemoved, rows: normalized.rows, outputCsv };
  const base = await envelope("normalization", SERVICE_VERSIONS.normalization, input, core, [
    { name: "normalized-ledger.csv", mediaType: "text/csv; charset=utf-8", content: outputCsv },
    { name: "normalization.json", mediaType: "application/json", content: JSON.stringify(core, null, 2) + "\n" },
  ]);
  return { ...base, ...core, version: SERVICE_VERSIONS.normalization };
}

/** Existing operating-report API, retained as the analytics service adapter. */
export async function runOperatingReport(input: string, inputType: "csv" | "json" = "csv"): Promise<ReportResult> {
  const rawRows = parseInputRows(input, inputType);
  const normalized = normalizeRows(rawRows);
  const totalsByCategory: Record<string, number> = {};
  let totalCents = 0;
  for (const row of normalized.rows) {
    const categoryTotal = (totalsByCategory[row.category] ?? 0) + row.amountCents;
    totalCents += row.amountCents;
    if (!Number.isSafeInteger(categoryTotal) || !Number.isSafeInteger(totalCents)) throw new Error("aggregate exceeds safe integer range");
    totalsByCategory[row.category] = categoryTotal;
  }
  const anomalies: { kind: string; detail: string }[] = [];
  for (const [category, cents] of Object.entries(totalsByCategory)) {
    if (Math.abs(cents) > 100_000 * 100) anomalies.push({ kind: "high_category_total", detail: `${category} exceeds 100,000.00` });
  }
  const html = `<!doctype html><meta charset="utf-8"><title>MERCERY operating report</title><style>body{font:16px system-ui;max-width:900px;margin:40px auto;padding:0 18px;color:#15232c}table{border-collapse:collapse;width:100%}td,th{padding:8px;border-bottom:1px solid #d8e0e4;text-align:left}.metric{display:inline-block;padding:14px;background:#edf5f2;margin:4px;border-radius:12px}</style><h1>Operating report</h1><p>Deterministic service version ${SERVICE_VERSIONS.analytics}</p><div class="metric"><strong>${normalized.rows.length}</strong><br>unique rows</div><div class="metric"><strong>${(totalCents / 100).toFixed(2)}</strong><br>total</div><h2>Category totals</h2><table><tr><th>Category</th><th>Amount</th></tr>${Object.entries(totalsByCategory).map(([category, cents]) => `<tr><td>${escapeHtml(category)}</td><td>${(cents / 100).toFixed(2)}</td></tr>`).join("")}</table><h2>Integrity</h2><p>Duplicate rows removed: ${normalized.duplicateRowsRemoved}<br>Anomalies: ${anomalies.length}</p>`;
  const core = {
    rowCount: normalized.rows.length,
    duplicateRowsRemoved: normalized.duplicateRowsRemoved,
    totalsByCategory,
    totalCents,
    anomalies,
    rows: normalized.rows,
    html,
  };
  const base = await envelope("analytics", SERVICE_VERSIONS.analytics, input, core, [
    { name: "operating-report.html", mediaType: "text/html; charset=utf-8", content: html },
    { name: "operating-report.json", mediaType: "application/json", content: JSON.stringify(core, null, 2) + "\n" },
  ]);
  return { ...base, ...core, version: SERVICE_VERSIONS.analytics };
}

/** Backward-compatible analytics adapter alias. */
export const runAnalytics = runOperatingReport;

export const ASSURANCE_INPUT_SCHEMA = {
  transactions: "[{id, amountCents, receiptStatus: 1|0x1|success}]",
  transferEvents: "[{transactionId, from, to, amountCents, canonical: true}]",
  journals: "[{transactionId, debitCents, creditCents}]",
  balanceEffects: "[{transactionId, beforeCents, afterCents, expectedDeltaCents}] (optional)",
} as const;

type AssuranceInput = {
  transactions: Record<string, unknown>[];
  transferEvents: Record<string, unknown>[];
  journals: Record<string, unknown>[];
  balanceEffects: Record<string, unknown>[];
};

function parseAssuranceInput(input: string): AssuranceInput {
  checkInputSize(input);
  let parsed: unknown;
  try { parsed = JSON.parse(input); } catch { throw new Error("assurance input must be valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("assurance input must be an object");
  const source = parsed as Record<string, unknown>;
  const arrays: AssuranceInput = { transactions: [], transferEvents: [], journals: [], balanceEffects: [] };
  for (const key of Object.keys(arrays) as (keyof AssuranceInput)[]) {
    const value = source[key] ?? [];
    if (!Array.isArray(value) || value.length > WORKER_INPUT_LIMITS.rows) throw new Error(`${key} must be an array of at most 10,000 entries`);
    arrays[key] = value.map((entry, index) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`${key}[${index}] must be an object`);
      const record = entry as Record<string, unknown>;
      if (Object.keys(record).length > WORKER_INPUT_LIMITS.csvColumns) throw new Error(`${key}[${index}] has too many fields`);
      for (const [field, value] of Object.entries(record)) {
        if (field.length > 128 || (typeof value === "string" && value.length > WORKER_INPUT_LIMITS.fieldCharacters)) throw new Error(`${key}[${index}] contains an oversized field`);
        if (value !== null && typeof value === "object") throw new Error(`${key}[${index}] fields must be scalar values`);
      }
      return record;
    });
  }
  if (arrays.transactions.length === 0) throw new Error("assurance requires at least one transaction");
  return arrays;
}

function safeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** Reconcile caller-supplied receipts, canonical transfer events, journals and optional balance deltas. */
export async function runAssurance(input: string): Promise<AssuranceResult> {
  const evidence = parseAssuranceInput(input);
  const findings: AssuranceFinding[] = [];
  const add = (code: string, id: string, detail: string) => findings.push({ code, transactionId: id, detail });
  const transactions = new Map<string, Record<string, unknown>>();
  const transactionAmounts = new Map<string, number>();
  let successfulReceiptCount = 0;

  evidence.transactions.forEach((transaction, index) => {
    const id = typeof transaction.id === "string" ? transaction.id.trim() : "";
    if (!id) { add("transaction_id_missing", `row-${index + 1}`, "Transaction has no stable id."); return; }
    if (transactions.has(id)) { add("duplicate_transaction", id, "Transaction id appears more than once."); return; }
    transactions.set(id, transaction);
    if (!safeInteger(transaction.amountCents) || transaction.amountCents <= 0) add("invalid_amount", id, "amountCents must be a positive safe integer.");
    else transactionAmounts.set(id, transaction.amountCents);
    const receiptStatus = transaction.receiptStatus;
    const success = receiptStatus === 1 || receiptStatus === "0x1" || receiptStatus === "success";
    if (!success) add("receipt_not_confirmed", id, "A successful receiptStatus (1, 0x1, or success) was not supplied.");
    else successfulReceiptCount++;
    if (transaction.canonical !== true) add("transaction_not_canonical", id, "Transaction evidence is not marked canonical.");
    if (typeof transaction.txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(transaction.txHash)) add("transaction_hash_missing", id, "A 32-byte transaction hash was not supplied.");
  });

  const transfersById = new Map<string, { total: number; count: number; canonical: boolean }>();
  evidence.transferEvents.forEach((event, index) => {
    const id = typeof event.transactionId === "string" ? event.transactionId : "";
    const tx = transactions.get(id);
    if (!tx) { add("orphan_transfer_event", id || `event-${index + 1}`, "Transfer event has no matching transaction."); return; }
    if (event.canonical !== true) add("transfer_event_not_canonical", id, "Token Transfer event is not marked canonical.");
    if (typeof event.from !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(event.from) || typeof event.to !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(event.to)) add("invalid_transfer_parties", id, "Transfer event must contain valid from and to addresses.");
    if (!safeInteger(event.amountCents) || event.amountCents <= 0) { add("invalid_transfer_amount", id, "Transfer amount must be a positive safe integer."); return; }
    const aggregate = transfersById.get(id) ?? { total: 0, count: 0, canonical: true };
    aggregate.total += event.amountCents;
    aggregate.count++;
    aggregate.canonical &&= event.canonical === true;
    if (!Number.isSafeInteger(aggregate.total)) add("transfer_aggregate_overflow", id, "Summed transfer amount exceeds safe integer range.");
    transfersById.set(id, aggregate);
  });
  let tokenEventMatchedCount = 0;
  for (const [id, amount] of transactionAmounts) {
    const transfers = transfersById.get(id);
    if (!transfers) add("token_transfer_missing", id, "No token Transfer event was supplied.");
    else if (transfers.total !== amount) add("token_transfer_amount_mismatch", id, `Transfer events total ${transfers.total} cents; transaction amount is ${amount} cents.`);
    else if (transfers.canonical) tokenEventMatchedCount++;
  }

  const journalsById = new Map<string, { debit: number; credit: number; count: number; valid: boolean }>();
  evidence.journals.forEach((journal, index) => {
    const id = typeof journal.transactionId === "string" ? journal.transactionId : "";
    if (!transactions.has(id)) { add("orphan_journal", id || `journal-${index + 1}`, "Journal entry has no matching transaction."); return; }
    if (!safeInteger(journal.debitCents) || journal.debitCents < 0 || !safeInteger(journal.creditCents) || journal.creditCents < 0 || (journal.debitCents === 0 && journal.creditCents === 0)) {
      add("invalid_journal_amount", id, "Debit and credit must be nonnegative safe integers and at least one must be positive.");
      return;
    }
    const aggregate = journalsById.get(id) ?? { debit: 0, credit: 0, count: 0, valid: true };
    aggregate.debit += journal.debitCents;
    aggregate.credit += journal.creditCents;
    aggregate.count++;
    aggregate.valid &&= Number.isSafeInteger(aggregate.debit) && Number.isSafeInteger(aggregate.credit);
    journalsById.set(id, aggregate);
  });
  let balancedJournalCount = 0;
  for (const id of transactions.keys()) {
    const journal = journalsById.get(id);
    if (!journal) add("journal_missing", id, "No balanced journal entries were supplied.");
    else if (!journal.valid || journal.debit !== journal.credit) add("journal_unbalanced", id, `Journal totals debit ${journal.debit} cents and credit ${journal.credit} cents.`);
    else {
      balancedJournalCount++;
      const transactionAmount = transactionAmounts.get(id);
      if (transactionAmount !== undefined && (journal.debit !== transactionAmount || journal.credit !== transactionAmount)) {
        add("journal_amount_mismatch", id, `Balanced journal totals ${journal.debit} cents; transaction amount is ${transactionAmount} cents.`);
      }
    }
  }

  let matchedBalanceEffectCount = 0;
  evidence.balanceEffects.forEach((effect, index) => {
    const id = typeof effect.transactionId === "string" ? effect.transactionId : "";
    if (!transactions.has(id)) { add("orphan_balance_effect", id || `balance-${index + 1}`, "Balance effect has no matching transaction."); return; }
    if (!safeInteger(effect.beforeCents) || !safeInteger(effect.afterCents) || !safeInteger(effect.expectedDeltaCents)) {
      add("invalid_balance_effect", id, "beforeCents, afterCents and expectedDeltaCents must be safe integers.");
      return;
    }
    const observedDelta = effect.afterCents - effect.beforeCents;
    if (!Number.isSafeInteger(observedDelta)) { add("invalid_balance_effect", id, "Observed balance delta exceeds safe integer range."); return; }
    if (observedDelta !== effect.expectedDeltaCents) add("balance_effect_mismatch", id, `Observed delta ${observedDelta} cents; expected ${effect.expectedDeltaCents} cents.`);
    else {
      const transactionAmount = transactionAmounts.get(id);
      if (transactionAmount !== undefined && Math.abs(effect.expectedDeltaCents) !== transactionAmount) add("balance_effect_amount_mismatch", id, `Balance delta ${Math.abs(effect.expectedDeltaCents)} cents does not equal transaction amount ${transactionAmount} cents.`);
      else matchedBalanceEffectCount++;
    }
  });

  const core = {
    verdict: findings.length === 0 ? "pass" as const : "review" as const,
    transactionCount: evidence.transactions.length,
    checkedTransferCount: evidence.transferEvents.length,
    checkedJournalCount: evidence.journals.length,
    checkedBalanceEffectCount: evidence.balanceEffects.length,
    findings,
    summary: { successfulReceiptCount, tokenEventMatchedCount, balancedJournalCount, matchedBalanceEffectCount },
  };
  const csv = ["code,transaction_id,detail", ...findings.map(finding => [finding.code, finding.transactionId, finding.detail].map(csvCell).join(","))].join("\n") + "\n";
  const html = `<!doctype html><meta charset="utf-8"><title>MERCERY assurance report</title><style>body{font:16px system-ui;max-width:900px;margin:40px auto;padding:0 18px;color:#15232c}table{border-collapse:collapse;width:100%}td,th{padding:8px;border-bottom:1px solid #d8e0e4;text-align:left}.status{padding:12px;background:${core.verdict === "pass" ? "#e6f5ed" : "#fff1d8"};border-radius:8px}</style><h1>Financial evidence assurance</h1><p class="status">${core.verdict.toUpperCase()} · ${core.findings.length} findings</p><p>Checked ${core.transactionCount} transactions, ${core.checkedTransferCount} token events, ${core.checkedJournalCount} journal entries and ${core.checkedBalanceEffectCount} balance effects.</p><table><tr><th>Code</th><th>Transaction</th><th>Finding</th></tr>${findings.map(f => `<tr><td>${escapeHtml(f.code)}</td><td>${escapeHtml(f.transactionId)}</td><td>${escapeHtml(f.detail)}</td></tr>`).join("")}</table><p>This deterministic adapter checks only the evidence supplied in the request; it does not query an RPC or independently prove chain canonicality.</p>`;
  const base = await envelope("assurance", SERVICE_VERSIONS.assurance, input, core, [
    { name: "assurance-findings.csv", mediaType: "text/csv; charset=utf-8", content: csv },
    { name: "assurance-report.html", mediaType: "text/html; charset=utf-8", content: html },
    { name: "assurance-report.json", mediaType: "application/json", content: JSON.stringify(core, null, 2) + "\n" },
  ]);
  return { ...base, ...core, version: SERVICE_VERSIONS.assurance };
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char] ?? char));
}
