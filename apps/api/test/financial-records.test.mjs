import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { decodeFunctionData, encodeEventTopics, encodeAbiParameters, encodeFunctionResult, keccak256, stringToHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = path.join(apiDir, "node_modules", ".bin", "wrangler");
const owner = privateKeyToAccount("0x" + "31".repeat(32));
const other = privateKeyToAccount("0x" + "32".repeat(32));
const outsider = privateKeyToAccount("0x" + "33".repeat(32));
const kernel = "0x9900000000000000000000000000000000000001";
const token = "0x456569838f1d43009A91ebA4263147Afd7233483";
const vault1 = "0x1100000000000000000000000000000000000001";
const vault2 = "0x2200000000000000000000000000000000000002";
const vault3 = "0x3300000000000000000000000000000000000003";
const blockHash = "0x" + "ab".repeat(32);
const txHash = "0x" + "cd".repeat(32);
const milestoneTxHash = "0x" + "de".repeat(32);
const orderId = "0x" + "ac".repeat(32);
const purchaseId = "0x" + "ef".repeat(32);
const secondPurchaseId = "0x" + "aa".repeat(32);
const serviceHash = keccak256(stringToHex("normalize-csv"));
const inputHash = keccak256(stringToHex("input"));
const amount = 125000n;
const purchaseEventAbi = [{ type: "event", name: "PurchaseCommitted", anonymous: false, inputs: [
  { indexed: true, name: "purchaseId", type: "bytes32" }, { indexed: true, name: "debtor", type: "uint256" },
  { indexed: true, name: "creditor", type: "uint256" }, { indexed: false, name: "amount", type: "uint256" }
] }];
const milestoneEventAbi = [{ type: "event", name: "MilestoneAccepted", anonymous: false, inputs: [
  { indexed: true, name: "orderId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }
] }];
const transferAbi = [{ type: "event", name: "Transfer", anonymous: false, inputs: [
  { indexed: true, name: "from", type: "address" }, { indexed: true, name: "to", type: "address" }, { indexed: false, name: "value", type: "uint256" }
] }];
const tokenBalanceAbi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] }
];
const callAbi = [
  { type: "function", name: "token", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "businesses", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }], outputs: [
    { name: "owner", type: "address" }, { name: "vault", type: "address" }, { name: "nameHash", type: "bytes32" },
    { name: "creditCap", type: "uint256" }, { name: "openExposure", type: "uint256" }, { name: "pendingExposure", type: "uint256" },
    { name: "operator", type: "address" }, { name: "operatorExpiry", type: "uint64" }, { name: "operatorPerPurchaseCap", type: "uint256" },
    { name: "operatorExposureCap", type: "uint256" }, { name: "operatorEpoch", type: "uint256" }, { name: "active", type: "bool" }
  ] },
  { type: "function", name: "orders", stateMutability: "view", inputs: [{ name: "orderId", type: "bytes32" }], outputs: [
    { name: "quoteId", type: "bytes32" }, { name: "payer", type: "address" }, { name: "providerBusinessId", type: "uint256" },
    { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" }, { name: "milestoneRecipient", type: "address" },
    { name: "released", type: "uint256" }, { name: "refunded", type: "uint256" }, { name: "deadline", type: "uint64" },
    { name: "acceptanceEnd", type: "uint64" }, { name: "inputHash", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" },
    { name: "deliveredAt", type: "uint64" }, { name: "status", type: "uint8" }, { name: "milestoneAccepted", type: "bool" }
  ] },
  { type: "function", name: "purchases", stateMutability: "view", inputs: [{ name: "purchaseId", type: "bytes32" }], outputs: [
    { name: "debtorBusinessId", type: "uint256" }, { name: "creditorBusinessId", type: "uint256" }, { name: "amount", type: "uint256" },
    { name: "dueDate", type: "uint64" }, { name: "acceptBy", type: "uint64" }, { name: "deliveryDeadline", type: "uint64" },
    { name: "acceptanceDeadline", type: "uint64" }, { name: "acceptanceWindow", type: "uint64" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }, { name: "reservedAmount", type: "uint256" },
    { name: "resolutionAmount", type: "uint256" }, { name: "immediate", type: "bool" }, { name: "debtorResolutionApproved", type: "bool" },
    { name: "creditorResolutionApproved", type: "bool" }, { name: "status", type: "uint8" }
  ] }
];
const fixture = {};
let persistDir, configPath, rpc, rpcUrl, worker, url, workerPort;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

before(async () => {
  persistDir = await mkdtemp(path.join(tmpdir(), "mercery-finance-test-"));
  configPath = path.join(persistDir, "wrangler.test.toml");
  await writeFile(configPath, `name = "mercery-api-finance-test"\nmain = "/workspace/apps/api/src/index.ts"\ncompatibility_date = "2026-12-09"\ncompatibility_flags = ["nodejs_compat"]\n\n[vars]\nCHAIN_ID = "44005"\nRPC_URL = "http://127.0.0.1:1"\nTOKEN_ADDRESS = "${token}"\nEXPLORER_URL = "https://explorer-test.qday.info"\nKERNEL_ADDRESS = "${kernel}"\nDEPLOY_BLOCK = "1"\nCONFIRMATIONS = "2"\nALLOWED_ORIGINS = "*"\nINPUT_LIMIT_BYTES = "2000000"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "mercery"\ndatabase_id = "5375e789-0ce8-49b3-8c04-1adbe15bef06"\nmigrations_dir = "/workspace/migrations"\n`);
  execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--file", "../../migrations/0001_initial.sql"], { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  execFileSync(wrangler, ["--config", configPath, "d1", "migrations", "apply", "mercery", "--local", "--persist-to", persistDir], { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  rpc = createServer(async (request, response) => {
    let raw = ""; for await (const chunk of request) raw += chunk;
    const { id: rpcId, method, params } = JSON.parse(raw); let result = null;
    if (method === "eth_chainId") result = "0xabe5";
    else if (method === "eth_blockNumber") result = "0xa";
    else if (method === "eth_getBlockByNumber") result = { number: params[0], hash: blockHash };
    else if (method === "eth_getTransactionByHash") result = { hash: fixture.txHash ?? txHash, from: owner.address, to: kernel, nonce: "0x1", blockNumber: "0x8", blockHash, input: "0x" };
    else if (method === "eth_getTransactionReceipt") result = fixture.receipt ?? null;
    else if (method === "eth_call") {
      if (params[0].to.toLowerCase() === token.toLowerCase()) {
        const tokenCall = decodeFunctionData({ abi: tokenBalanceAbi, data: params[0].data });
        if (tokenCall.functionName === "decimals") result = encodeFunctionResult({ abi: tokenBalanceAbi, functionName: "decimals", result: 6 });
        else {
          const account = String(tokenCall.args[0]).toLowerCase(); const tag = params[1];
          const balance = fixture.tokenBalances?.[`${tag}:${account}`] ?? 0n;
          result = encodeFunctionResult({ abi: tokenBalanceAbi, functionName: "balanceOf", result: balance });
        }
      } else {
      const decoded = decodeFunctionData({ abi: callAbi, data: params[0].data });
      if (decoded.functionName === "token") {
        result = encodeFunctionResult({ abi: callAbi, functionName: "token", result: token });
      } else if (decoded.functionName === "businesses") {
        const n = Number(decoded.args[0]);
        result = encodeFunctionResult({ abi: callAbi, functionName: "businesses", result: [n === 1 ? owner.address : other.address, n === 1 ? vault1 : n === 2 ? vault2 : vault3,
          "0x" + "00".repeat(32), 10_000_000n, 0n, 0n, n === 1 ? other.address : "0x0000000000000000000000000000000000000000",
          n === 1 ? BigInt(Math.floor(Date.now() / 1000) + 86400) : 0n, 500000n, 0n, 0n, true] });
      } else if (decoded.functionName === "orders") {
        result = encodeFunctionResult({ abi: callAbi, functionName: "orders", result: ["0x" + "01".repeat(32), owner.address, 1n, 120000n, 20000n, vault3,
          0n, 0n, 2000000000n, 0n, inputHash, "0x" + "00".repeat(32), 0n, 2, false] });
      } else if (decoded.functionName === "purchases") {
        result = encodeFunctionResult({ abi: callAbi, functionName: "purchases", result: [1n, 2n, amount, 2_000_000_000n, 2_000_000_000n, 2_000_000_000n,
          0n, 86400n, serviceHash, inputHash, "0x" + "00".repeat(32), 0n, 0n, false, false, false, 1] });
      }
      }
    }
    response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ jsonrpc: "2.0", id: rpcId, result }));
  });
  await new Promise(resolve => rpc.listen(0, "127.0.0.1", resolve));
  rpcUrl = `http://127.0.0.1:${rpc.address().port}`;
  const portProbe = createServer(); await new Promise(resolve => portProbe.listen(0, "127.0.0.1", resolve)); workerPort = portProbe.address().port; await new Promise(resolve => portProbe.close(resolve));
  url = `http://127.0.0.1:${workerPort}`;
  await startWorker(rpcUrl);
});

async function startWorker(rpcUrl) {
  worker = spawn(wrangler, ["--config", configPath, "dev", "--local", "--ip", "127.0.0.1", "--port", String(workerPort), "--persist-to", persistDir, "--var", `RPC_URL:${rpcUrl}`],
    { cwd: apiDir, env: { ...process.env, WRANGLER_SEND_METRICS: "false", NO_COLOR: "1" }, stdio: "inherit", detached: true });
  const end = Date.now() + 30_000;
  while (Date.now() < end) { try { if ((await fetch(`${url}/v1/health`)).ok) return; } catch {} await delay(200); }
  throw new Error("API worker did not become ready");
}

async function stopWorker() {
  if (!worker?.pid) return;
  const oldWorker = worker;
  const exited = new Promise(resolve => oldWorker.once("exit", resolve));
  try { process.kill(-oldWorker.pid, "SIGTERM"); } catch {}
  await Promise.race([exited, delay(3000)]);
  worker = undefined;
}

after(async () => {
  await stopWorker();
  if (rpc?.listening) await new Promise(resolve => rpc.close(resolve));
});

async function post(pathname, body, tokenValue, key) {
  const headers = { "content-type": "application/json", authorization: `Bearer ${tokenValue}` };
  if (key) headers["idempotency-key"] = key;
  return fetch(url + pathname, { method: "POST", headers, body: JSON.stringify(body) });
}
async function login(account) {
  let response = await fetch(url + "/v1/auth/challenge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: account.address }) });
  const challenge = await response.json(); const signature = await account.signMessage({ message: challenge.message });
  response = await fetch(url + "/v1/auth/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challengeId: challenge.challengeId, address: account.address, signature }) });
  assert.equal(response.status, 200); return (await response.json()).sessionToken;
}
function normalize(value) {
  if (typeof value === "bigint") return { $bigint: value.toString() };
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])]));
  return value;
}
function canonical(value) { return JSON.stringify(normalize(value)); }
function hexSha(value) { return "0x" + createHash("sha256").update(value).digest("hex"); }
async function signedBody(account, previousHash = null, sequence = 1, options = {}) {
  const recordedAt = options.recordedAt ?? 1_800_000_000;
  const entries = options.entries ?? [
    { account: "expense.services", direction: "debit", amountUnits: amount.toString(), category: "supplier_work" },
    { account: "payable.suppliers", direction: "credit", amountUnits: amount.toString(), category: "supplier_work" }
  ];
  const event = { purchaseId: options.purchaseId ?? purchaseId, debtor: 1n, creditor: 2n, amount };
  const decisionBody = { enterpriseId: "1", sequence, previousHash, recordedAt,
    policy: { version: "policy-1", reasonCode: "supplier_work_accepted" },
    input: { digest: "0x" + "11".repeat(32), chainId: 44005, kernel, transactionHash: txHash, blockNumber: 8, blockHash,
      logIndex: options.logIndex ?? 0, eventName: "PurchaseCommitted", event },
    action: { kind: "recognize_supplier_obligation" },
    outcome: { asset: token.toLowerCase(), decimals: 6, amountUnits: amount.toString(), entries } };
  const payloadHash = hexSha(canonical(decisionBody));
  const signature = await account.signMessage({ message: `MERCERY_DECISION_V1:${payloadHash}` });
  return { businessId: 1, transactionHash: txHash, logIndex: options.logIndex ?? 0, previousHash, recordedAt,
    decision: { policyVersion: "policy-1", inputDigest: "0x" + "11".repeat(32), reasonCode: "supplier_work_accepted", action: { kind: "recognize_supplier_obligation" } },
    entries, signature };
}

async function signedMilestoneBody(account, businessId, previousHash = null, sequence = 1) {
  const amount = 20_000n; const recordedAt = 1_800_000_050; const logIndex = 0;
  const event = { orderId, amount };
  const entries = [
    { account: "cash.tusd8", direction: "debit", amountUnits: amount.toString(), category: "milestone_received" },
    { account: "milestone_revenue", direction: "credit", amountUnits: amount.toString(), category: "milestone_received" }
  ];
  const decisionBody = { enterpriseId: String(businessId), sequence, previousHash, recordedAt,
    policy: { version: "policy-1", reasonCode: "milestone_received" },
    input: { digest: "0x" + "22".repeat(32), chainId: 44005, kernel, transactionHash: milestoneTxHash, blockNumber: 8,
      blockHash, logIndex, eventName: "MilestoneAccepted", event },
    action: { kind: "recognize_milestone_receipt" }, outcome: { asset: token.toLowerCase(), decimals: 6, amountUnits: amount.toString(), entries } };
  const payloadHash = hexSha(canonical(decisionBody));
  const signature = await account.signMessage({ message: `MERCERY_DECISION_V1:${payloadHash}` });
  return { businessId, transactionHash: milestoneTxHash, logIndex, previousHash, recordedAt,
    decision: { policyVersion: "policy-1", inputDigest: "0x" + "22".repeat(32), reasonCode: "milestone_received", action: { kind: "recognize_milestone_receipt" } }, entries, signature };
}

test("financial records enforce signed ownership, canonical event binding, balanced journals, idempotency and CAS chain writes", async () => {
  const logTopics = encodeEventTopics({ abi: purchaseEventAbi, eventName: "PurchaseCommitted", args: { purchaseId, debtor: 1n, creditor: 2n } });
  const secondTopics = encodeEventTopics({ abi: purchaseEventAbi, eventName: "PurchaseCommitted", args: { purchaseId: secondPurchaseId, debtor: 1n, creditor: 2n } });
  fixture.receipt = { transactionHash: txHash, status: "0x1", blockNumber: "0x8", blockHash, from: owner.address, to: kernel,
    logs: [
      { address: kernel, topics: logTopics, data: encodeAbiParameters([{ type: "uint256" }], [amount]), logIndex: "0x0", transactionHash: txHash, blockNumber: "0x8", blockHash },
      { address: kernel, topics: secondTopics, data: encodeAbiParameters([{ type: "uint256" }], [amount]), logIndex: "0x1", transactionHash: txHash, blockNumber: "0x8", blockHash }
    ] };
  const ownerToken = await login(owner); const otherToken = await login(other);

  const denied = await fetch(`${url}/v1/financial/head?businessId=1`, { headers: { authorization: `Bearer ${otherToken}` } });
  assert.equal(denied.status, 404);
  const unbalancedBody = await signedBody(owner, null, 1, { entries: [
    { account: "a", direction: "debit", amountUnits: "1", category: "test" }, { account: "b", direction: "credit", amountUnits: "2", category: "test" }
  ] });
  const unbalanced = await post("/v1/financial/records", unbalancedBody, ownerToken, "journal-unbalanced-01");
  assert.equal(unbalanced.status, 400);

  const body = await signedBody(owner);
  const competing = await Promise.all([
    post("/v1/financial/records", body, ownerToken, "finance-concurrent-01"),
    post("/v1/financial/records", body, ownerToken, "finance-concurrent-02")
  ]);
  const statuses = competing.map(response => response.status);
  const responseTexts = await Promise.all(competing.map(response => response.clone().text()));
  assert.equal(statuses.filter(status => status === 201).length, 1, `${statuses.join(",")}: ${responseTexts.join(" | ")}`);
  assert.ok(statuses.some(status => status === 409 || status === 202));
  const createdResponse = competing[statuses.indexOf(201)]; const created = await createdResponse.json();
  assert.equal(created.chainBinding.canonical, true);
  assert.equal(created.chainBinding.amountUnits, amount.toString());
  assert.equal(created.journalEntries.length, 2);
  const idemKey = statuses[0] === 201 ? "finance-concurrent-01" : "finance-concurrent-02";
  const replay = await post("/v1/financial/records", body, ownerToken, idemKey);
  assert.equal(replay.status, 200); assert.equal((await replay.json()).recordHash, created.recordHash);
  const changed = await post("/v1/financial/records", { ...body, decision: { ...body.decision, reasonCode: "changed" } }, ownerToken, idemKey);
  assert.equal(changed.status, 409);

  const headResponse = await fetch(`${url}/v1/financial/head?businessId=1`, { headers: { authorization: `Bearer ${ownerToken}` } });
  const head = await headResponse.json(); assert.equal(head.sequence, 1); assert.equal(head.lastHash, created.recordHash);
  const reportResponse = await fetch(`${url}/v1/financial/report?businessId=1`, { headers: { authorization: `Bearer ${ownerToken}` } });
  assert.equal(reportResponse.status, 200, await reportResponse.clone().text()); const report = await reportResponse.json();
  assert.equal(report.totals.balanced, true); assert.equal(report.recordCount, 1); assert.equal(report.totals.debits, amount.toString());
  const recordsResponse = await fetch(`${url}/v1/financial/records?businessId=1`, { headers: { authorization: `Bearer ${ownerToken}` } });
  assert.equal((await recordsResponse.json()).records.length, 1);

  fixture.receipt = { ...fixture.receipt, status: "0x0" };
  const failed = await post("/v1/financial/records", await signedBody(owner, created.recordHash, 2), ownerToken, "finance-failed-rcpt");
  assert.equal(failed.status, 409);
  fixture.receipt = { ...fixture.receipt, status: "0x1" };
  const changedCanonical = await post("/v1/financial/records", await signedBody(owner, created.recordHash, 2, { logIndex: 1, purchaseId: secondPurchaseId }), ownerToken, "finance-next-record");
  assert.equal(changedCanonical.status, 201);
  const secondRecord = await changedCanonical.json();

  const milestoneTopics = encodeEventTopics({ abi: milestoneEventAbi, eventName: "MilestoneAccepted", args: { orderId } });
  const transferTopics = encodeEventTopics({ abi: transferAbi, eventName: "Transfer", args: { from: kernel, to: vault3 } });
  fixture.txHash = milestoneTxHash;
  fixture.receipt = { transactionHash: milestoneTxHash, status: "0x1", blockNumber: "0x8", blockHash, from: owner.address, to: kernel,
    logs: [
      { address: kernel, topics: milestoneTopics, data: encodeAbiParameters([{ type: "uint256" }], [20_000n]), logIndex: "0x0", transactionHash: milestoneTxHash, blockNumber: "0x8", blockHash },
      { address: token, topics: transferTopics, data: encodeAbiParameters([{ type: "uint256" }], [20_000n]), logIndex: "0x1", transactionHash: milestoneTxHash, blockNumber: "0x8", blockHash }
    ] };
  fixture.tokenBalances = {
    [`0x7:${kernel}`]: 1_000_000n, [`0x8:${kernel}`]: 980_000n,
    [`0x7:${vault3}`]: 5_000n, [`0x8:${vault3}`]: 25_000n
  };
  const unrelated = await post("/v1/financial/records", await signedMilestoneBody(other, 2), otherToken, "milestone-unrelated-biz");
  assert.equal(unrelated.status, 403);
  fixture.tokenBalances[`0x8:${vault3}`] = 25_001n;
  const wrongDelta = await post("/v1/financial/records", await signedMilestoneBody(other, 3), otherToken, "milestone-bad-balance");
  assert.equal(wrongDelta.status, 409);
  assert.equal((await wrongDelta.json()).error, "financial_token_balance_effect_mismatch");
  fixture.tokenBalances[`0x8:${vault3}`] = 25_000n;
  const milestoneAccepted = await post("/v1/financial/records", await signedMilestoneBody(other, 3), otherToken, "milestone-good-balance");
  assert.equal(milestoneAccepted.status, 201);
  assert.equal((await milestoneAccepted.json()).chainBinding.amountUnits, "20000");
  const providerMilestone = await post("/v1/financial/records", await signedMilestoneBody(owner, 1, secondRecord.recordHash, 3), ownerToken,
    "milestone-provider-liability");
  assert.equal(providerMilestone.status, 201, await providerMilestone.clone().text());
  assert.equal((await providerMilestone.json()).chainBinding.amountUnits, "20000");

  const approvalInput = "owner approval recoverable input";
  const approvalInputDigest = keccak256(stringToHex(approvalInput));
  const approvalBody = { businessId: 1, policyVersion: "controller-v1", policyDigest: "0x" + "33".repeat(32), inputDigest: approvalInputDigest, inputPayload: approvalInput,
    reasonCode: "expected_margin_below_floor", terms: { debtorBusinessId: 1, creditorBusinessId: 2, amountUnits: "32000", serviceId: serviceHash,
      inputHash: approvalInputDigest, immediate: false, acceptBy: 1900000000, deliveryDeadline: 1900000100, acceptanceWindow: 3600, dueDate: 1900000200 } };
  const mismatchedApprovalPayload = await post("/v1/approvals", { ...approvalBody, inputPayload: "different exact payload" }, otherToken, "policy-approval-bad-payload");
  assert.equal(mismatchedApprovalPayload.status, 409);
  assert.equal((await mismatchedApprovalPayload.json()).error, "approval_input_digest_mismatch");
  const past = Math.floor(Date.now() / 1000) - 100;
  const expiredApproval = await post("/v1/approvals", { ...approvalBody, terms: { ...approvalBody.terms,
    acceptBy: past, deliveryDeadline: past + 1, dueDate: past + 2 } }, otherToken, "policy-approval-expired");
  assert.equal(expiredApproval.status, 409);
  assert.equal((await expiredApproval.json()).error, "approval_terms_expired");
  const approvalCreated = await post("/v1/approvals", approvalBody, otherToken, "policy-approval-create-01");
  assert.equal(approvalCreated.status, 201); const approval = await approvalCreated.json();
  assert.equal(approval.status, "pending");
  assert.equal(approval.inputPayload, approvalInput);
  assert.equal(approval.terms.amountUnits, "32000");
  const approvalReplay = await post("/v1/approvals", approvalBody, otherToken, "policy-approval-create-01");
  assert.equal(approvalReplay.status, 200); assert.equal((await approvalReplay.json()).approvalDigest, approval.approvalDigest);
  const approvalConflict = await post("/v1/approvals", { ...approvalBody, terms: { ...approvalBody.terms, amountUnits: "32001" } }, otherToken, "policy-approval-create-01");
  assert.equal(approvalConflict.status, 409);
  const operatorSignature = await other.signMessage({ message: `MERCERY_POLICY_APPROVAL_V1:${approval.approvalDigest}` });
  const operatorCannotApprove = await post(`/v1/approvals/${approval.approvalRequestId}/approve`, { approvalDigest: approval.approvalDigest, signature: operatorSignature },
    otherToken, "policy-approval-operator-denied");
  assert.equal(operatorCannotApprove.status, 404);
  const ownerSignature = await owner.signMessage({ message: approval.approvalMessage });
  const approved = await post(`/v1/approvals/${approval.approvalRequestId}/approve`, { approvalDigest: approval.approvalDigest, signature: ownerSignature },
    ownerToken, "policy-approval-owner-approve");
  assert.equal(approved.status, 200); assert.equal((await approved.json()).status, "approved");
  const approvalList = await fetch(`${url}/v1/approvals?businessId=1`, { headers: { authorization: `Bearer ${ownerToken}` } });
  assert.equal(approvalList.status, 200);
  const listedApproval = (await approvalList.json()).requests[0];
  assert.equal(listedApproval.status, "approved");
  assert.equal(listedApproval.inputPayload, approvalInput);

  const outsiderToken = await login(outsider);
  const outsiderList = await fetch(`${url}/v1/approvals?businessId=1`, { headers: { authorization: `Bearer ${outsiderToken}` } });
  assert.equal(outsiderList.status, 200);
  assert.equal((await outsiderList.json()).requests.length, 0);

  // Read paths re-check the immutable signature and journal instead of presenting
  // corrupted database rows as verified financial evidence.
  const tamperJournal = `UPDATE journal_entries SET amount_units='125001' WHERE decision_id='${created.decisionId}'`;
  await stopWorker();
  execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--command", tamperJournal],
    { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  await startWorker(rpcUrl);
  const corruptedReport = await fetch(`${url}/v1/financial/report?businessId=1`, { headers: { authorization: `Bearer ${ownerToken}` } });
  assert.equal(corruptedReport.status, 503);
  assert.equal((await corruptedReport.json()).error, "financial_record_integrity_failure");
  const corruptedApproval = `UPDATE owner_approval_requests SET approval_signature='0x${"00".repeat(65)}' WHERE approval_digest='${approval.approvalDigest}'`;
  await stopWorker();
  execFileSync(wrangler, ["d1", "execute", "mercery", "--local", "--persist-to", persistDir, "--command", corruptedApproval],
    { cwd: apiDir, encoding: "utf8", stdio: "ignore" });
  await startWorker(rpcUrl);
  const corruptedApprovalList = await fetch(`${url}/v1/approvals?businessId=1`, { headers: { authorization: `Bearer ${ownerToken}` } });
  assert.equal(corruptedApprovalList.status, 503);
  assert.equal((await corruptedApprovalList.json()).error, "approval_record_integrity_failure");
});
