import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const viem = require("viem");
const { privateKeyToAccount } = require("viem/accounts");
const apiUrl = process.env.MERCERY_API_URL ?? "https://mercery-api.delealufejoel.workers.dev";
const rpcUrl = process.env.RPC_URL ?? "https://rpc-test.qday.info";
const manifest = JSON.parse(await fs.readFile("deployments/aevum-44005.json", "utf8"));
const evidence = JSON.parse(await fs.readFile("evidence/v4-commercial-clearing.json", "utf8"));
const kernel = manifest.contracts.CommerceKernel.address.toLowerCase();
const token = manifest.token.address.toLowerCase();
if (!evidence.completedAt || !evidence.clearing?.executeTx || evidence.purchases.length !== 3) throw new Error("V4 commercial clearing evidence is incomplete");
const wallets = JSON.parse(await fs.readFile(process.env.MERCERY_WALLETS_FILE ?? "/tmp/mercery-wallets.json", "utf8")).data;
const abi = JSON.parse(await fs.readFile("artifacts/forge/CommerceKernel.sol/CommerceKernel.json", "utf8")).abi;
const chain = viem.defineChain({ id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
function rpc(method, params = []) {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  let lastError;
  for (const delay of [0, 250, 800, 1600]) {
    if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    try {
      const raw = execFileSync("curl", ["-fsS", "--max-time", "35", "-X", "POST", "-H", "content-type: application/json", "--data-binary", payload, rpcUrl],
        { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      const body = JSON.parse(raw);
      if (body.error) throw new Error(`RPC ${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
      return body.result;
    } catch (error) { lastError = error; }
  }
  throw lastError ?? new Error(`RPC ${method} failed`);
}
const client = viem.createPublicClient({ chain, transport: viem.custom({ request: ({ method, params }) => rpc(method, params ?? []) }) });
const accounts = new Map();
for (const business of manifest.businesses) {
  const key = wallets.find((item) => item.address.toLowerCase() === business.owner.toLowerCase())?.private_key;
  if (!key) throw new Error(`Missing existing owner key for enterprise ${business.id}`);
  const account = privateKeyToAccount(key);
  if (account.address.toLowerCase() !== business.owner.toLowerCase()) throw new Error(`Owner key mismatch for enterprise ${business.id}`);
  accounts.set(Number(business.id), account);
}
const sessions = new Map();
const sha256 = (value) => `0x${createHash("sha256").update(value).digest("hex")}`;
function canonical(value) {
  if (typeof value === "bigint") return { $bigint: value.toString() };
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonical);
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}
async function api(path, method, body, headers = {}) {
  const args = ["-sS", "--max-time", "45", "-X", method, "-H", "accept: application/json"];
  if (body !== undefined) args.push("-H", "content-type: application/json");
  for (const [name, value] of Object.entries(headers)) args.push("-H", `${name}: ${value}`);
  if (body !== undefined) args.push("--data-binary", JSON.stringify(body));
  args.push("-w", "\n%{http_code}", new URL(path, apiUrl).toString());
  let raw; let lastError;
  for (const delay of [0, 500, 1500]) {
    if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    try { raw = execFileSync("curl", args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }); break; }
    catch (error) { lastError = error; }
  }
  if (!raw) throw lastError ?? new Error(`Request failed: ${method} ${path}`);
  const split = raw.lastIndexOf("\n"); const status = Number(raw.slice(split + 1));
  let result; try { result = JSON.parse(raw.slice(0, split)); } catch { result = raw.slice(0, split); }
  if (status < 200 || status >= 300) throw new Error(`${method} ${path} returned ${status}: ${JSON.stringify(result)}`);
  return result;
}
async function session(account) {
  const key = account.address.toLowerCase();
  if (sessions.has(key)) return sessions.get(key);
  const challenge = await api("/v1/auth/challenge", "POST", { address: account.address });
  const signature = await account.signMessage({ message: challenge.message });
  const result = await api("/v1/auth/verify", "POST", { address: account.address, challengeId: challenge.challengeId, signature });
  sessions.set(key, result.sessionToken);
  return result.sessionToken;
}
async function sourceEvent(purchase) {
  const receipt = await client.getTransactionReceipt({ hash: purchase.debtorAcceptanceTx });
  if (receipt.status !== "success") throw new Error(`ObligationAccepted receipt reverted for ${purchase.purchaseId}`);
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  if (block.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) throw new Error(`ObligationAccepted receipt is noncanonical for ${purchase.purchaseId}`);
  const eventAbi = abi.find((item) => item.type === "event" && item.name === "ObligationAccepted");
  const topic = viem.keccak256(viem.toBytes("ObligationAccepted(bytes32,uint256)")).toLowerCase();
  const logs = receipt.logs.filter((log) => log.address.toLowerCase() === kernel && log.topics[0]?.toLowerCase() === topic);
  const matched = logs.map((log) => ({ log, args: viem.decodeEventLog({ abi: [eventAbi], data: log.data, topics: log.topics }).args }))
    .filter((item) => item.args.obligationId.toLowerCase() === purchase.purchaseId.toLowerCase() && item.args.amount === BigInt(purchase.amountUnits));
  if (matched.length !== 1) throw new Error(`Expected one exact ObligationAccepted event for ${purchase.purchaseId}`);
  const { log, args } = matched[0];
  const logIndex = Number(log.logIndex);
  const inputDigest = sha256(JSON.stringify({ chainId: 44005, transactionHash: purchase.debtorAcceptanceTx.toLowerCase(), logIndex,
    eventName: "ObligationAccepted", event: args }, (_key, value) => typeof value === "bigint" ? value.toString() : value));
  return { receipt, logIndex, args, inputDigest };
}
async function submitRecord(purchase, businessId, role) {
  const account = accounts.get(businessId);
  const event = await sourceEvent(purchase);
  const amount = BigInt(purchase.amountUnits);
  const isDebtor = role === "debtor";
  const entries = isDebtor
    ? [
      { account: "Supplier service expense", direction: "debit", amountUnits: amount.toString(), category: "supplier_service_expense" },
      { account: "Accepted supplier payable", direction: "credit", amountUnits: amount.toString(), category: "supplier_service_expense" },
    ]
    : [
      { account: "Accepted supplier receivable", direction: "debit", amountUnits: amount.toString(), category: "supplier_service_revenue" },
      { account: "Supplier service revenue", direction: "credit", amountUnits: amount.toString(), category: "supplier_service_revenue" },
    ];
  const bearer = await session(account);
  const head = await api(`/v1/financial/head?businessId=${businessId}`, "GET", undefined, { authorization: `Bearer ${bearer}` });
  const recordedAt = Math.floor(Date.now() / 1000);
  const action = { type: "recognize_accepted_supplier_obligation", role, purchaseId: purchase.purchaseId,
    counterpartyBusinessId: isDebtor ? purchase.creditorBusinessId : purchase.debtorBusinessId, serviceId: purchase.serviceId,
    jobId: purchase.jobId, artifactDigest: purchase.outputDigest };
  const decisionBody = {
    enterpriseId: String(businessId), sequence: Number(head.sequence) + 1, previousHash: head.lastHash ?? null, recordedAt,
    policy: { version: "enterprise-controller-v1", reasonCode: isDebtor ? "supplier_obligation_accepted_payable" : "supplier_obligation_accepted_receivable" },
    input: { digest: event.inputDigest, chainId: 44005, kernel, transactionHash: purchase.debtorAcceptanceTx.toLowerCase(),
      blockNumber: Number(event.receipt.blockNumber), blockHash: event.receipt.blockHash.toLowerCase(), logIndex: event.logIndex,
      eventName: "ObligationAccepted", event: event.args },
    action,
    outcome: { asset: token, decimals: 6, amountUnits: amount.toString(), entries },
  };
  const payloadHash = sha256(JSON.stringify(canonical(decisionBody)));
  const signature = await account.signMessage({ message: `MERCERY_DECISION_V1:${payloadHash}` });
  const request = { businessId, transactionHash: purchase.debtorAcceptanceTx.toLowerCase(), logIndex: event.logIndex,
    previousHash: head.lastHash ?? null, recordedAt,
    decision: { policyVersion: decisionBody.policy.version, inputDigest: event.inputDigest, reasonCode: decisionBody.policy.reasonCode, action },
    entries, signature };
  const created = await api("/v1/financial/records", "POST", request, {
    authorization: `Bearer ${bearer}`,
    "idempotency-key": `v4-obligation-${purchase.purchaseId.slice(2, 18)}-${businessId}`,
  });
  if (!created.chainBinding?.canonical || created.chainBinding.eventName !== "ObligationAccepted"
    || created.chainBinding.amountUnits !== amount.toString() || created.payloadHash?.toLowerCase() !== payloadHash.toLowerCase()) {
    throw new Error(`Financial record failed chain/signature reconciliation for purchase ${purchase.purchaseId}, business ${businessId}`);
  }
  return { businessId, role, purchaseId: purchase.purchaseId, transactionHash: purchase.debtorAcceptanceTx,
    amountUnits: amount.toString(), sequence: created.sequence, previousHash: created.previousHash,
    recordHash: created.recordHash, payloadHash: created.payloadHash, chainBinding: created.chainBinding, journalEntries: created.journalEntries };
}

const submittedRecords = [];
for (const purchase of evidence.purchases) {
  submittedRecords.push(await submitRecord(purchase, purchase.debtorBusinessId, "debtor"));
  submittedRecords.push(await submitRecord(purchase, purchase.creditorBusinessId, "creditor"));
}
const reports = [];
for (const businessId of [1, 2, 3]) {
  const bearer = await session(accounts.get(businessId));
  const records = await api(`/v1/financial/records?businessId=${businessId}`, "GET", undefined, { authorization: `Bearer ${bearer}` });
  const report = await api(`/v1/financial/report?businessId=${businessId}`, "GET", undefined, { authorization: `Bearer ${bearer}` });
  if (!report.totals.balanced || report.totals.debits !== report.totals.credits) throw new Error(`Business ${businessId} financial report is unbalanced`);
  reports.push({ businessId, recordCount: report.recordCount, journalLineCount: report.journalLineCount, totals: report.totals,
    accounts: report.accounts, head: report.head, records: records.records.filter((record) => submittedRecords.some((item) => item.businessId === businessId && item.recordHash === record.record_hash)) });
}
const output = { network: { chainId: 44005, kernel, token, tokenDecimals: 6 }, runId: evidence.runId,
  recordedAt: new Date().toISOString(), records: submittedRecords, reports };
await fs.writeFile("evidence/v4-financial-records.json", `${JSON.stringify(output, null, 2)}\n`);
console.log(JSON.stringify({ recordCount: submittedRecords.length, records: submittedRecords.map(({ businessId, role, amountUnits, sequence, recordHash }) => ({ businessId, role, amountUnits, sequence, recordHash })),
  reports: reports.map(({ businessId, recordCount, totals }) => ({ businessId, recordCount, totals })) }));
