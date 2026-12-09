import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { runAnalytics, runAssurance, runNormalization, runOperatingReport } from "../src/index.ts";

const digest = value => createHash("sha256").update(value).digest("hex");

test("normalization canonicalizes, deduplicates and publishes inspectable deterministic artifacts", async () => {
  const input = 'date,category,description,amount\n2026-02-03,  Office   supplies ,"Paper, pens",12.50\n2026-02-03,Office supplies,"Paper, pens",12.50\n';
  const result = await runNormalization(input);
  assert.equal(result.service.id, "normalization");
  assert.equal(result.version, "normalization-1.0.0");
  assert.equal(result.inputDigest, digest(input));
  assert.equal(result.rowCount, 1);
  assert.equal(result.duplicateRowsRemoved, 1);
  assert.equal(result.rows[0].category, "Office supplies");
  assert.equal(result.rows[0].amountCents, 1250);
  assert.match(result.outputCsv, /"Paper, pens"/);
  assert.equal(result.artifacts.find(artifact => artifact.name === "normalized-ledger.csv").content, result.outputCsv);
  for (const artifact of result.artifacts) assert.equal(artifact.sha256, digest(artifact.content));
  const retry = await runNormalization(input);
  assert.equal(retry.outputDigest, result.outputDigest);
});

test("normalization bounds payloads and rejects invalid calendar dates and malformed CSV", async () => {
  await assert.rejects(runNormalization('date,category,description,amount\n2026-02-30,Ops,x,1.00'), /invalid calendar date/);
  await assert.rejects(runNormalization('date,date,description,amount\n2026-01-01,Ops,x,1'), /headers must be nonempty and unique/);
  await assert.rejects(runNormalization("x".repeat(2_000_001)), /2 MB limit/);
  await assert.rejects(runNormalization('[{"date":"2026-01-01","amount":"1","extra":{"nested":true}}]', "json"), /scalar values/);
});

test("analytics preserves the operating report API while returning its report artifacts", async () => {
  const input = JSON.stringify([
    { date: "2026-04-01", category: "sales", description: "invoice A", amount: "25.00" },
    { date: "2026-04-01", category: "cost", description: "hosting", amount: "-5.00" },
  ]);
  const report = await runOperatingReport(input, "json");
  const analytics = await runAnalytics(input, "json");
  assert.equal(report.version, "report-1.0.0");
  assert.equal(report.totalCents, 2000);
  assert.equal(report.rowCount, 2);
  assert.equal(report.totalsByCategory.sales, 2500);
  assert.equal(report.totalsByCategory.cost, -500);
  assert.equal(report.service.id, "analytics");
  assert.ok(report.artifacts.some(artifact => artifact.name === "operating-report.html"));
  assert.equal(analytics.outputDigest, report.outputDigest);
});

test("assurance reconciles successful receipt, canonical token event, balanced journal and balance effect", async () => {
  const inputObject = {
    transactions: [{ id: "purchase-7", txHash: `0x${"a".repeat(64)}`, amountCents: 1250, receiptStatus: "0x1", canonical: true }],
    transferEvents: [{ transactionId: "purchase-7", from: `0x${"1".repeat(40)}`, to: `0x${"2".repeat(40)}`, amountCents: 1250, canonical: true }],
    journals: [
      { transactionId: "purchase-7", debitCents: 1250, creditCents: 0 },
      { transactionId: "purchase-7", debitCents: 0, creditCents: 1250 },
    ],
    balanceEffects: [{ transactionId: "purchase-7", beforeCents: 5000, afterCents: 3750, expectedDeltaCents: -1250 }],
  };
  const input = JSON.stringify(inputObject);
  const result = await runAssurance(input);
  assert.equal(result.verdict, "pass");
  assert.deepEqual(result.summary, {
    successfulReceiptCount: 1,
    tokenEventMatchedCount: 1,
    balancedJournalCount: 1,
    matchedBalanceEffectCount: 1,
  });
  assert.equal(result.service.id, "assurance");
  assert.equal(result.inputDigest, digest(input));
  assert.equal(result.artifacts.find(artifact => artifact.name === "assurance-findings.csv").content, "code,transaction_id,detail\n");
  for (const artifact of result.artifacts) assert.equal(artifact.sha256, digest(artifact.content));
});

test("assurance reports missing and inconsistent financial evidence instead of passing", async () => {
  const result = await runAssurance(JSON.stringify({
    transactions: [{ id: "purchase-8", amountCents: 500, receiptStatus: 0, canonical: false, txHash: "bad" }],
    transferEvents: [{ transactionId: "purchase-8", from: "bad", to: "bad", amountCents: 400, canonical: false }],
    journals: [{ transactionId: "purchase-8", debitCents: 500, creditCents: 0 }],
    balanceEffects: [{ transactionId: "purchase-8", beforeCents: 1000, afterCents: 100, expectedDeltaCents: -500 }],
  }));
  assert.equal(result.verdict, "review");
  const codes = new Set(result.findings.map(finding => finding.code));
  for (const code of ["receipt_not_confirmed", "transaction_not_canonical", "transaction_hash_missing", "invalid_transfer_parties", "transfer_event_not_canonical", "token_transfer_amount_mismatch", "journal_unbalanced", "balance_effect_mismatch"]) {
    assert.ok(codes.has(code), `expected finding ${code}`);
  }
});

test("assurance ties balanced journals and observed balance effects to transaction value", async () => {
  const result = await runAssurance(JSON.stringify({
    transactions: [{ id: "purchase-9", txHash: `0x${"b".repeat(64)}`, amountCents: 1250, receiptStatus: 1, canonical: true }],
    transferEvents: [{ transactionId: "purchase-9", from: `0x${"3".repeat(40)}`, to: `0x${"4".repeat(40)}`, amountCents: 1250, canonical: true }],
    journals: [{ transactionId: "purchase-9", debitCents: 500, creditCents: 500 }],
    balanceEffects: [{ transactionId: "purchase-9", beforeCents: 900, afterCents: 400, expectedDeltaCents: -500 }],
  }));
  assert.equal(result.verdict, "review");
  assert.ok(result.findings.some(finding => finding.code === "journal_amount_mismatch"));
  assert.ok(result.findings.some(finding => finding.code === "balance_effect_amount_mismatch"));
});
