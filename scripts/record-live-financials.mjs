import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const viem = require("viem");
const { privateKeyToAccount } = require("viem/accounts");
const rpcUrl = process.env.RPC_URL ?? "https://rpc-test.qday.info";
const apiUrl = process.env.MERCERY_API_URL ?? "https://mercery-api.delealufejoel.workers.dev";
const kernel = "0x1cea44fb36058316f5c72f460c269d053ac16583";
const token = "0x456569838f1d43009a91eba4263147afd7233483";
const orderId = "0x356999515820d3ccbbe1ae95d776d2e654e22e694292c3d4a2ab6dc2c8fa2c93";
const transactions = {
  funded: "0x61edcfd6e5a5ca4a746b16a0a5c5500631ad46c5df31e1bc7584f5bee079a18c",
  milestone: "0xca27495bbfb91fcb168eacebbec45621edb6e11ff87faf3294c9b34363fc2bc3",
  completed: "0xbd038093add41230c84224484731af846acaf74780d1b501656bc8807d1f64c5",
};
const abi = JSON.parse(await fs.readFile(new URL("../artifacts/forge/CommerceKernel.sol/CommerceKernel.json", import.meta.url), "utf8")).abi;
const chain = { id: 44005, name: "QDay Aevum", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } } };
const provider = { request: async ({ method, params = [] }) => {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const raw = execFileSync("curl", ["-fsS", "--max-time", "35", "-H", "content-type: application/json", "-d", payload, rpcUrl], { encoding: "utf8" });
  const response = JSON.parse(raw);
  if (response.error) throw new Error(response.error.message);
  return response.result;
} };
const client = viem.createPublicClient({ chain, transport: viem.custom(provider) });
const owners = {
  1: privateKeyToAccount(requireKey("BUSINESS_A_PRIVATE_KEY")),
  2: privateKeyToAccount(requireKey("BUSINESS_B_PRIVATE_KEY")),
  3: privateKeyToAccount(requireKey("BUSINESS_C_PRIVATE_KEY")),
};
const sessions = new Map();
const sha = (value) => "0x" + createHash("sha256").update(value).digest("hex");
function requireKey(name) {
  const value = process.env[name];
  if (!value || !/^(0x)?[0-9a-fA-F]{64}$/.test(value)) throw new Error(name + " must be supplied in the protected shell environment");
  return value.startsWith("0x") ? value : "0x" + value;
}
function canonical(value) {
  if (typeof value === "bigint") return { $bigint: value.toString() };
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonical);
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}
async function api(path, method, body, headers) {
  const requestMethod = method ?? "GET";
  const requestHeaders = { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(headers ?? {}) };
  const args = ["-sS", "--max-time", "45", "-X", requestMethod];
  for (const [name, value] of Object.entries(requestHeaders)) args.push("-H", name + ": " + value);
  if (body !== undefined) args.push("--data-binary", JSON.stringify(body));
  args.push("-w", "\n%{http_code}", new URL(path, apiUrl).toString());
  const raw = execFileSync("curl", args, { encoding: "utf8" });
  const split = raw.lastIndexOf("\n");
  const status = Number(raw.slice(split + 1));
  let result;
  try { result = JSON.parse(raw.slice(0, split)); } catch { result = raw.slice(0, split); }
  if (status < 200 || status >= 300) throw new Error(requestMethod + " " + path + " returned " + status + ": " + JSON.stringify(result));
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
async function readEvent(transactionHash, eventName, signature) {
  const receipt = await client.getTransactionReceipt({ hash: transactionHash });
  if (receipt.status !== "success") throw new Error(eventName + " transaction reverted");
  const eventAbi = abi.find((item) => item.type === "event" && item.name === eventName);
  const expectedTopic = viem.keccak256(viem.toBytes(signature)).toLowerCase();
  const logs = receipt.logs.filter((log) => log.address.toLowerCase() === kernel && log.topics[0]?.toLowerCase() === expectedTopic);
  if (logs.length !== 1) throw new Error(eventName + " receipt must have exactly one matching event");
  const log = logs[0];
  const args = viem.decodeEventLog({ abi: [eventAbi], data: log.data, topics: log.topics }).args;
  const inputDigest = sha(JSON.stringify({ chainId: 44005, transactionHash: transactionHash.toLowerCase(),
    logIndex: Number(log.logIndex), eventName, event: args }, (_key, value) => typeof value === "bigint" ? value.toString() : value));
  return { receipt, logIndex: Number(log.logIndex), args, inputDigest };
}
async function submitRecord(spec) {
  const owner = owners[spec.businessId];
  const source = await readEvent(spec.transactionHash, spec.eventName, spec.eventSignature);
  if (String(source.args.orderId).toLowerCase() !== orderId) throw new Error(spec.eventName + " order does not match");
  const amountUnits = String(source.args.amount);
  const bearer = await session(owner);
  const head = await api("/v1/financial/head?businessId=" + spec.businessId, "GET", undefined, { authorization: "Bearer " + bearer });
  const recordedAt = Math.floor(Date.now() / 1000);
  const decisionBody = {
    enterpriseId: String(spec.businessId), sequence: Number(head.sequence) + 1, previousHash: head.lastHash ?? null, recordedAt,
    policy: { version: "enterprise-controller-v1", reasonCode: spec.reasonCode },
    input: { digest: source.inputDigest, chainId: 44005, kernel, transactionHash: spec.transactionHash.toLowerCase(),
      blockNumber: Number(source.receipt.blockNumber), blockHash: source.receipt.blockHash.toLowerCase(), logIndex: source.logIndex,
      eventName: spec.eventName, event: source.args },
    action: spec.action,
    outcome: { asset: token, decimals: 6, amountUnits, entries: spec.entries },
  };
  const payloadHash = sha(JSON.stringify(canonical(decisionBody)));
  const signature = await owner.signMessage({ message: "MERCERY_DECISION_V1:" + payloadHash });
  const request = { businessId: spec.businessId, transactionHash: spec.transactionHash.toLowerCase(), logIndex: source.logIndex,
    previousHash: head.lastHash ?? null, recordedAt,
    decision: { policyVersion: decisionBody.policy.version, inputDigest: source.inputDigest, reasonCode: spec.reasonCode, action: spec.action },
    entries: spec.entries, signature };
  const created = await api("/v1/financial/records", "POST", request, {
    authorization: "Bearer " + bearer,
    "idempotency-key": "order-" + spec.eventName + "-" + spec.businessId + "-" + orderId.slice(2, 18),
  });
  if (!created.chainBinding?.canonical || created.payloadHash?.toLowerCase() !== payloadHash.toLowerCase()) {
    throw new Error(spec.eventName + " record did not bind to its canonical event or signed payload");
  }
  return { businessId: spec.businessId, transactionHash: spec.transactionHash, eventName: spec.eventName, amountUnits,
    sequence: created.sequence, previousHash: created.previousHash, recordHash: created.recordHash, payloadHash: created.payloadHash,
    chainBinding: created.chainBinding, journalEntries: created.journalEntries };
}

const eventSignature = { OrderFunded: "OrderFunded(bytes32,bytes32,uint256)", MilestoneAccepted: "MilestoneAccepted(bytes32,uint256)",
  OrderCompleted: "OrderCompleted(bytes32,uint256)" };
const records = [];
records.push(await submitRecord({ businessId: 1, transactionHash: transactions.funded, eventName: "OrderFunded",
  eventSignature: eventSignature.OrderFunded, reasonCode: "customer_order_funded",
  action: { type: "recognize_restricted_customer_order", orderId, providerBusinessId: 1 },
  entries: [
    { account: "Restricted customer escrow", direction: "debit", amountUnits: "120000", category: "customer_order" },
    { account: "Deferred service revenue", direction: "credit", amountUnits: "100000", category: "customer_order" },
    { account: "Milestone payable", direction: "credit", amountUnits: "20000", category: "customer_order" },
  ] }));
records.push(await submitRecord({ businessId: 1, transactionHash: transactions.milestone, eventName: "MilestoneAccepted",
  eventSignature: eventSignature.MilestoneAccepted, reasonCode: "authorized_milestone_paid_to_approved_supplier",
  action: { type: "settle_milestone_payable", orderId, recipientBusinessId: 3 },
  entries: [
    { account: "Milestone payable", direction: "debit", amountUnits: "20000", category: "milestone_settlement" },
    { account: "Restricted customer escrow", direction: "credit", amountUnits: "20000", category: "milestone_settlement" },
  ] }));
records.push(await submitRecord({ businessId: 3, transactionHash: transactions.milestone, eventName: "MilestoneAccepted",
  eventSignature: eventSignature.MilestoneAccepted, reasonCode: "milestone_received_from_customer_order",
  action: { type: "recognize_milestone_receipt", orderId, providerBusinessId: 1 },
  entries: [
    { account: "Cash tUSD8", direction: "debit", amountUnits: "20000", category: "milestone_revenue" },
    { account: "Milestone revenue", direction: "credit", amountUnits: "20000", category: "milestone_revenue" },
  ] }));
records.push(await submitRecord({ businessId: 1, transactionHash: transactions.completed, eventName: "OrderCompleted",
  eventSignature: eventSignature.OrderCompleted, reasonCode: "customer_order_fully_accepted",
  action: { type: "recognize_final_customer_payment", orderId, providerBusinessId: 1 },
  entries: [
    { account: "Cash tUSD8", direction: "debit", amountUnits: "100000", category: "customer_revenue" },
    { account: "Deferred service revenue", direction: "credit", amountUnits: "100000", category: "customer_revenue" },
  ] }));

const reports = [];
const recordsByBusiness = {};
for (const businessId of [1, 2, 3]) {
  const bearer = await session(owners[businessId]);
  const result = await api("/v1/financial/records?businessId=" + businessId, "GET", undefined, { authorization: "Bearer " + bearer });
  const report = await api("/v1/financial/report?businessId=" + businessId, "GET", undefined, { authorization: "Bearer " + bearer });
  if (!report.totals.balanced || report.totals.debits !== report.totals.credits) throw new Error("business " + businessId + " report is unbalanced");
  recordsByBusiness[businessId] = result.records;
  reports.push({ businessId, recordCount: report.recordCount, journalLineCount: report.journalLineCount,
    totals: report.totals, accounts: report.accounts, head: report.head });
}
await fs.mkdir(new URL("../evidence/", import.meta.url), { recursive: true });
const evidence = { network: { chainId: 44005, kernel, token, tokenDecimals: 6 }, orderId,
  recordedAt: new Date().toISOString(), submittedRecords: records, recordsByBusiness, reports };
await fs.writeFile(new URL("../evidence/live-financial-records.json", import.meta.url), JSON.stringify(evidence, null, 2) + "\n");
console.log(JSON.stringify({ recorded: records.map(({ businessId, eventName, amountUnits, sequence, recordHash }) =>
  ({ businessId, eventName, amountUnits, sequence, recordHash })), reports }));
