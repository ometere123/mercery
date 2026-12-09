import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const viem = require("viem");
const { privateKeyToAccount } = require("viem/accounts");
const apiUrl = process.env.MERCERY_API_URL ?? "https://mercery-api.delealufejoel.workers.dev";
function account(name) {
  const key = process.env[name];
  if (!key || !/^(0x)?[0-9a-fA-F]{64}$/.test(key)) throw new Error(name + " must be supplied in the protected shell environment");
  return privateKeyToAccount(key.startsWith("0x") ? key : "0x" + key);
}
const operator = account("OPERATOR_A_PRIVATE_KEY");
const owner = account("BUSINESS_A_PRIVATE_KEY");
async function api(path, method, body, headers) {
  const args = ["-sS", "--max-time", "45", "-X", method];
  const requestHeaders = { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(headers ?? {}) };
  for (const [name, value] of Object.entries(requestHeaders)) args.push("-H", name + ": " + value);
  if (body !== undefined) args.push("--data-binary", JSON.stringify(body));
  args.push("-w", "\n%{http_code}", new URL(path, apiUrl).toString());
  const raw = execFileSync("curl", args, { encoding: "utf8" });
  const split = raw.lastIndexOf("\n");
  const status = Number(raw.slice(split + 1));
  let result;
  try { result = JSON.parse(raw.slice(0, split)); } catch { result = raw.slice(0, split); }
  if (status < 200 || status >= 300) throw new Error(method + " " + path + " returned " + status + ": " + JSON.stringify(result));
  return result;
}
async function session(wallet) {
  const challenge = await api("/v1/auth/challenge", "POST", { address: wallet.address });
  const signature = await wallet.signMessage({ message: challenge.message });
  const result = await api("/v1/auth/verify", "POST", { address: wallet.address, challengeId: challenge.challengeId, signature });
  return result.sessionToken;
}
const inputPayload = JSON.stringify({
  proposal: "normalize-csv supplier obligation",
  expectedCostUnits: "210000",
  proposedCommitmentUnits: "250000",
  limitUnits: "200000",
  explanation: "The deterministic controller rejects this proposal because it exceeds the approved per-purchase cap.",
});
const inputDigest = viem.keccak256(viem.stringToHex(inputPayload));
const policyDigest = "0x" + createHash("sha256").update("mercery-enterprise-policy-v1:business-1").digest("hex");
const now = Math.floor(Date.now() / 1000);
const terms = {
  debtorBusinessId: 1,
  creditorBusinessId: 2,
  amountUnits: "250000",
  serviceId: viem.keccak256(viem.stringToHex("normalize-csv")),
  inputHash: inputDigest,
  immediate: false,
  acceptBy: now + 3600,
  deliveryDeadline: now + 7200,
  acceptanceWindow: 3600,
  dueDate: now + 86400,
};
const evidencePath = new URL("../evidence/live-owner-approval.json", import.meta.url);
try {
  const existing = JSON.parse(await fs.readFile(evidencePath, "utf8"));
  if (existing.inputDigest?.toLowerCase() === inputDigest.toLowerCase()
    && existing.ownerAddress?.toLowerCase() === owner.address.toLowerCase()
    && existing.terms?.amountUnits === terms.amountUnits && existing.status === "approved") {
    const priorSigner = await viem.recoverMessageAddress({
      message: "MERCERY_POLICY_APPROVAL_V1:" + existing.approvalDigest, signature: existing.approvalSignature,
    });
    if (priorSigner.toLowerCase() === owner.address.toLowerCase()) {
      console.log(JSON.stringify({ requestId: existing.requestId, status: existing.status, reusedEvidence: true, execution: existing.execution }));
      process.exit(0);
    }
  }
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}
const operatorSession = await session(operator);
const request = await api("/v1/approvals", "POST", {
  businessId: 1,
  policyVersion: "enterprise-controller-v1",
  policyDigest,
  inputDigest,
  inputPayload,
  reasonCode: "operator_request_above_per_purchase_cap",
  terms,
}, { authorization: "Bearer " + operatorSession, "idempotency-key": "approval-out-of-policy-normalize-csv-250000-" + terms.acceptBy });
if (request.status !== "pending" || request.ownerAddress.toLowerCase() !== owner.address.toLowerCase()) {
  throw new Error("operator request was not stored as pending for the authorized owner");
}
const approvalSignature = await owner.signMessage({ message: "MERCERY_POLICY_APPROVAL_V1:" + request.approvalDigest });
const ownerSession = await session(owner);
const approved = await api("/v1/approvals/" + encodeURIComponent(request.approvalRequestId) + "/approve", "POST", {
  approvalDigest: request.approvalDigest,
  signature: approvalSignature,
}, { authorization: "Bearer " + ownerSession, "idempotency-key": "approve-out-of-policy-normalize-csv-" + request.approvalRequestId });
if (approved.status !== "approved" || approved.ownerAddress.toLowerCase() !== owner.address.toLowerCase()) {
  throw new Error("owner signature was not accepted for the approval request");
}
const evidence = {
  chainId: 44005,
  businessId: 1,
  policyVersion: "enterprise-controller-v1",
  reasonCode: "operator_request_above_per_purchase_cap",
  requestId: request.approvalRequestId,
  operatorAddress: operator.address,
  ownerAddress: owner.address,
  policyDigest,
  inputDigest,
  inputPayload,
  terms,
  termsDigest: request.termsDigest,
  approvalDigest: request.approvalDigest,
  status: approved.status,
  approvalSignature,
  approvedAt: approved.approvedAt,
  execution: "No purchase or tUSD8 transfer was executed; the requested 250000 base units exceeded the configured 200000 per-purchase cap.",
  recordedAt: new Date().toISOString(),
};
await fs.mkdir(new URL("../evidence/", import.meta.url), { recursive: true });
await fs.writeFile(evidencePath, JSON.stringify(evidence, null, 2) + "\n");
console.log(JSON.stringify({ requestId: evidence.requestId, status: evidence.status, businessId: evidence.businessId,
  amountUnits: terms.amountUnits, execution: evidence.execution }));
