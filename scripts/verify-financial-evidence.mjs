import fs from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const { keccak256, recoverMessageAddress, stringToHex } = require("viem");
const root = new URL("../", import.meta.url);
const read = (path) => JSON.parse(fs.readFileSync(new URL(path, root), "utf8"));
const ledger = read("evidence/live-financial-records.json");
const approval = read("evidence/live-owner-approval.json");
// These signed decision records are historical V3 records. Keep their chain
// bindings pointed at the archived V3 deployment and verifier, never the active V4 manifest.
const manifest = read("deployments/aevum-44005-v3-superseded.json");
const live = read("evidence/aevum-44005-live-verification-2026-12-09.json");
const fail = (message) => { throw new Error("financial evidence verification failed: " + message); };
function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalize(value[key])]));
  return value;
}
function comparable(value) {
  if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1 && typeof value.$bigint === "string") {
    return value.$bigint;
  }
  if (Array.isArray(value)) return value.map(comparable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, comparable(value[key])]));
  return value;
}
const canonical = (value) => JSON.stringify(normalize(value));
const sha = (value) => "0x" + createHash("sha256").update(value).digest("hex");
const business = (id) => manifest.businesses.find((item) => Number(item.id) === Number(id));
const liveTx = new Map(live.transactions.map((item) => [item.hash.toLowerCase(), item]));
let verifiedRecords = 0;
const reportSummaries = [];

if (live.verified !== true || live.chainId !== 44005 || live.kernel.toLowerCase() !== manifest.contracts.CommerceKernel.address.toLowerCase()) {
  fail("live verifier evidence does not match the archived Aevum V3 deployment");
}
for (const [businessIdText, records] of Object.entries(ledger.recordsByBusiness)) {
  const businessId = Number(businessIdText);
  const enterprise = business(businessId);
  if (!enterprise) fail("record references unknown business " + businessId);
  const ordered = [...records].sort((a, b) => Number(a.payload.sequence) - Number(b.payload.sequence));
  let prior = null;
  let debits = 0n;
  let credits = 0n;
  for (let index = 0; index < ordered.length; index++) {
    const stored = ordered[index];
    const record = stored.payload;
    const body = {
      enterpriseId: record.enterpriseId, sequence: record.sequence, previousHash: record.previousHash,
      recordedAt: record.recordedAt, policy: record.policy, input: record.input, action: record.action, outcome: record.outcome,
    };
    if (record.enterpriseId !== String(businessId) || Number(record.sequence) !== index + 1) fail("non-contiguous decision chain for business " + businessId);
    if ((record.previousHash ?? null)?.toLowerCase?.() !== (prior ?? null)?.toLowerCase?.()) fail("broken previous hash for business " + businessId);
    const payloadHash = sha(canonical(body));
    if (payloadHash.toLowerCase() !== record.payloadHash.toLowerCase()) fail("payload hash mismatch for business " + businessId + " sequence " + record.sequence);
    const sig = record.walletSignature;
    if (!sig || sig.scheme !== "eip191" || sig.signedPayloadHash.toLowerCase() !== payloadHash.toLowerCase()) fail("missing or mismatched wallet signature metadata");
    const recovered = await recoverMessageAddress({ message: "MERCERY_DECISION_V1:" + payloadHash, signature: sig.signature });
    if (recovered.toLowerCase() !== enterprise.owner.toLowerCase() || sig.signer.toLowerCase() !== enterprise.owner.toLowerCase()) {
      fail("decision signer is not the registered owner for business " + businessId);
    }
    const chainHash = sha(canonical({ payloadHash, walletSignature: sig }));
    if (chainHash.toLowerCase() !== record.hash.toLowerCase() || chainHash.toLowerCase() !== stored.record_hash.toLowerCase()) {
      fail("record hash mismatch for business " + businessId + " sequence " + record.sequence);
    }
    if (stored.source_tx.toLowerCase() !== record.input.transactionHash.toLowerCase()
      || stored.source_event_name !== record.input.eventName || Number(stored.source_log_index) !== Number(record.input.logIndex)
      || Number(record.input.chainId) !== 44005 || record.input.kernel.toLowerCase() !== manifest.contracts.CommerceKernel.address.toLowerCase()) {
      fail("database event binding differs from signed decision");
    }
    const receipt = liveTx.get(stored.source_tx.toLowerCase());
    if (!receipt) fail("decision source transaction is missing from the live receipt verifier");
    const txEvidence = manifest.verification.transactions.find((item) => item.hash.toLowerCase() === stored.source_tx.toLowerCase());
    const manifestEvent = txEvidence?.events.find((item) => item.signature.startsWith(record.input.eventName + "("));
    if (!manifestEvent || canonical(comparable(record.input.event)) !== canonical(comparable(manifestEvent.args))) fail("signed event arguments differ from published receipt evidence");
    if (!receipt.eventsVerified.some((item) => item.signature === manifestEvent.signature)) fail("source event was not verified in the live receipt run");
    const amount = BigInt(record.outcome.amountUnits);
    let eventAmount;
    const event = comparable(record.input.event);
    eventAmount = BigInt(event.amount ?? event.payment ?? event.releasedExposure ?? 0);
    if (eventAmount !== amount) fail("journal amount differs from canonical source event");
    let rowDebit = 0n;
    let rowCredit = 0n;
    const entries = stored.journalEntries.map((line) => ({
      account: line.account, direction: line.direction, amountUnits: String(line.amountUnits), category: line.category,
    }));
    for (const line of record.outcome.entries) {
      const n = BigInt(line.amountUnits);
      if (line.direction === "debit") rowDebit += n;
      else if (line.direction === "credit") rowCredit += n;
      else fail("invalid journal direction");
    }
    if (rowDebit !== amount || rowCredit !== amount || canonical(entries) !== canonical(record.outcome.entries)) {
      fail("signed and persisted journal lines do not balance to the chain event");
    }
    debits += rowDebit;
    credits += rowCredit;
    prior = chainHash;
    verifiedRecords++;
  }
  const report = ledger.reports.find((item) => item.businessId === businessId);
  if (!report || !report.totals.balanced || BigInt(report.totals.debits) !== debits || BigInt(report.totals.credits) !== credits
    || report.head.lastHash?.toLowerCase() !== prior?.toLowerCase() || Number(report.head.sequence) !== ordered.length) {
    fail("enterprise report does not reconcile to the signed record chain for business " + businessId);
  }
  reportSummaries.push({ businessId, recordCount: ordered.length, debitUnits: debits.toString(), creditUnits: credits.toString(), head: prior });
}

const operatorBusiness = business(approval.businessId);
if (!operatorBusiness || approval.ownerAddress.toLowerCase() !== operatorBusiness.owner.toLowerCase()
  || approval.operatorAddress.toLowerCase() !== operatorBusiness.operator.toLowerCase()) fail("approval participants do not match registered business roles");
if (keccak256(stringToHex(approval.inputPayload)).toLowerCase() !== approval.inputDigest.toLowerCase()
  || approval.terms.inputHash.toLowerCase() !== approval.inputDigest.toLowerCase()) fail("approval input digest mismatch");
if (approval.terms.amountUnits !== "250000" || BigInt(approval.terms.amountUnits) <= 200000n) fail("approval is not the recorded out-of-policy amount");
const policyTx = manifest.verification.transactions.find((item) => item.functionName === "setPolicy" && Number(item.args[0]) === approval.businessId);
if (!policyTx || BigInt(policyTx.args[1]) !== 200000n) fail("approval cap does not match the owner-configured per-purchase limit");
const termsHash = sha(canonical(approval.terms));
if (termsHash.toLowerCase() !== approval.termsDigest.toLowerCase()) fail("approval terms digest mismatch");
const approvalBody = {
  requestId: approval.requestId, businessId: approval.businessId, ownerAddress: approval.ownerAddress.toLowerCase(),
  requesterAddress: approval.operatorAddress.toLowerCase(), policyVersion: approval.policyVersion,
  policyDigest: approval.policyDigest.toLowerCase(), inputDigest: approval.inputDigest.toLowerCase(),
  inputPayload: approval.inputPayload, reasonCode: approval.reasonCode, termsDigest: approval.termsDigest,
};
const approvalDigest = sha(canonical(approvalBody));
if (approvalDigest.toLowerCase() !== approval.approvalDigest.toLowerCase()) fail("owner approval digest mismatch");
const signer = await recoverMessageAddress({ message: "MERCERY_POLICY_APPROVAL_V1:" + approvalDigest, signature: approval.approvalSignature });
if (signer.toLowerCase() !== operatorBusiness.owner.toLowerCase() || approval.status !== "approved") fail("approval was not signed by the registered owner");
if (!String(approval.execution).includes("No purchase or tUSD8 transfer was executed")) fail("approval evidence must state that no spending occurred");

console.log(JSON.stringify({ verified: true, decisionRecords: verifiedRecords, businesses: reportSummaries,
  ownerApproval: { requestId: approval.requestId, businessId: approval.businessId, amountUnits: approval.terms.amountUnits,
    capUnits: String(policyTx.args[1]), signedBy: signer, executed: false } }, null, 2));
