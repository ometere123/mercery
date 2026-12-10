import fs from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const viem = require("viem");
const { privateKeyToAccount } = require("viem/accounts");
const apiUrl = process.env.MERCERY_API_URL ?? "https://mercery-api.delealufejoel.workers.dev";
const rpcUrl = "https://rpc-test.qday.info";
const manifest = JSON.parse(await fs.readFile("deployments/aevum-44005.json", "utf8"));
const migration = JSON.parse(await fs.readFile("evidence/v3-v4-treasury-migration.json", "utf8"));
const wallets = JSON.parse(await fs.readFile(process.env.MERCERY_WALLETS_FILE ?? "/tmp/mercery-wallets.json", "utf8")).data;
const kernel = manifest.contracts.CommerceKernel.address;
const token = manifest.token.address;
const kernelAbi = JSON.parse(await fs.readFile("artifacts/forge/CommerceKernel.sol/CommerceKernel.json", "utf8")).abi;
const purchaseOutputNames = kernelAbi.find((item) => item.type === "function" && item.name === "purchases").outputs.map((item) => item.name);
const vaultAbi = JSON.parse(await fs.readFile("artifacts/forge/CommerceKernel.sol/EnterpriseVault.json", "utf8")).abi;
const tokenAbi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "event", name: "Transfer", anonymous: false, inputs: [{ name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }] },
];
const chain = viem.defineChain({ id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });

function rpc(method, params = []) {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const raw = execFileSync("curl", ["-fsS", "--max-time", "35", "-X", "POST", "-H", "content-type: application/json", "--data-binary", payload, rpcUrl], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const body = JSON.parse(raw);
  if (body.error) throw new Error(`RPC ${method}: ${body.error.message}`);
  return body.result;
}
const transport = viem.custom({ request: ({ method, params }) => rpc(method, params ?? []) });
const publicClient = viem.createPublicClient({ chain, transport });
function accountFor(address) {
  const record = wallets.find((item) => item.address.toLowerCase() === address.toLowerCase());
  if (!record?.private_key) throw new Error(`Missing existing wallet signer for ${address}`);
  const account = privateKeyToAccount(record.private_key);
  if (account.address.toLowerCase() !== address.toLowerCase()) throw new Error(`Wallet key does not match ${address}`);
  return account;
}
const businesses = manifest.businesses.map((business) => {
  const vault = manifest.contracts.EnterpriseVaults.find((entry) => Number(entry.businessId) === Number(business.id));
  return { id: Number(business.id), owner: business.owner, operator: business.operator, vault: vault.address,
    ownerAccount: accountFor(business.owner), operatorAccount: accountFor(business.operator) };
});
const serviceIds = Object.fromEntries(["operating-report", "normalize-csv", "assurance-check"].map((value) => [value, viem.keccak256(viem.stringToHex(value))]));
const filePath = process.env.MERCERY_CLEARING_EVIDENCE ?? "evidence/v4-commercial-clearing.json";
const restrictedOrderId = process.env.MERCERY_RESTRICTED_ORDER_ID;
if (restrictedOrderId && !/^0x[0-9a-f]{64}$/i.test(restrictedOrderId)) throw new Error("Invalid restricted order ID");
if (restrictedOrderId && filePath === "evidence/v4-commercial-clearing.json") throw new Error("Use a separate evidence file for the restricted-escrow scenario");
async function readRestrictedEscrow(blockNumber) {
  const units = await publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "totalEscrow", blockNumber });
  const cash = await publicClient.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [kernel], blockNumber });
  if (cash !== units) throw new Error("Restricted liability differs from kernel cash");
  if (!restrictedOrderId) {
    if (units !== 0n) throw new Error("Expected no restricted customer escrow for this scenario");
    return { units, order: null };
  }
  const order = await publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "orders", args: [restrictedOrderId], blockNumber });
  if (units <= 0n || BigInt(order[3]) - BigInt(order[6]) - BigInt(order[7]) !== units) {
    throw new Error("Named customer order must account for all nonzero restricted escrow");
  }
  return { units, order: order.map(value => typeof value === "bigint" ? value.toString() : value) };
}
let evidence;
try {
  evidence = JSON.parse(await fs.readFile(filePath, "utf8"));
  if (evidence.completedAt || evidence.clearing?.executeTx) throw new Error(`${filePath} already contains a completed run`);
  if (evidence.kernel?.toLowerCase() !== kernel.toLowerCase() || evidence.token?.toLowerCase() !== token.toLowerCase()) throw new Error(`${filePath} belongs to a different deployment`);
} catch (error) {
  if (error.code !== "ENOENT") throw error;
  evidence = {
    runId: `v4-clearing-${new Date().toISOString().slice(0, 10)}-${randomBytes(4).toString("hex")}`,
    startedAt: new Date().toISOString(), chainId: 44005, kernel, token,
    migrationInputReceipts: migration.businessTreasuries.map((business) => ({ businessId: business.businessId, depositTx: business.transactions.find((tx) => tx.action === "deposit").hash, amountUnits: business.amountUnits })),
    treasuryReshape: { withdrawals: [], residualFunding: null }, purchases: [], transactions: [], revertedDirectSettlementSimulations: [], clearing: null,
  };
}
async function save() { const temp = `${filePath}.tmp`; await fs.writeFile(temp, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o644 }); await fs.rename(temp, filePath); }
async function readPurchase(purchaseId) {
  const values = await publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "purchases", args: [purchaseId] });
  return Object.fromEntries(purchaseOutputNames.map((name, index) => [name, values[index]]));
}
async function write(label, signer, address, abi, functionName, args) {
  const wallet = viem.createWalletClient({ account: signer, chain, transport });
  const hash = await wallet.writeContract({ address, abi, functionName, args });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: 2 });
  if (receipt.status !== "success") throw new Error(`${label} reverted: ${hash}`);
  const tx = await publicClient.getTransaction({ hash });
  const row = { label, hash, from: tx.from, to: tx.to, calldata: tx.input, blockNumber: Number(receipt.blockNumber), blockHash: receipt.blockHash,
    gasUsed: receipt.gasUsed.toString(), effectiveGasPrice: receipt.effectiveGasPrice?.toString(), functionName, args: args.map((item) => typeof item === "bigint" ? item.toString() : item) };
  evidence.transactions.push(row); await save();
  console.log(JSON.stringify({ label, hash, blockNumber: row.blockNumber, gasUsed: row.gasUsed }));
  return { hash, receipt, row };
}
async function api(path, method, body, bearer, idempotencyKey) {
  const headers = ["-H", "accept: application/json"];
  if (body !== undefined) headers.push("-H", "content-type: application/json");
  if (bearer) headers.push("-H", `authorization: Bearer ${bearer}`);
  if (idempotencyKey) headers.push("-H", `idempotency-key: ${idempotencyKey}`);
  const args = ["-fsS", "--max-time", "60", "-X", method, ...headers];
  if (body !== undefined) args.push("--data-binary", JSON.stringify(body));
  args.push("-w", "\n%{http_code}", new URL(path, apiUrl).toString());
  const raw = execFileSync("curl", args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  const separator = raw.lastIndexOf("\n"); const status = Number(raw.slice(separator + 1));
  let result; try { result = JSON.parse(raw.slice(0, separator)); } catch { result = raw.slice(0, separator); }
  if (status < 200 || status >= 300) throw new Error(`${method} ${path} -> ${status}: ${JSON.stringify(result)}`);
  return result;
}
const sessions = new Map();
async function session(account) {
  if (sessions.has(account.address.toLowerCase())) return sessions.get(account.address.toLowerCase());
  const challenge = await api("/v1/auth/challenge", "POST", { address: account.address });
  const signature = await account.signMessage({ message: challenge.message });
  const result = await api("/v1/auth/verify", "POST", { address: account.address, challengeId: challenge.challengeId, signature });
  sessions.set(account.address.toLowerCase(), result.sessionToken);
  return result.sessionToken;
}
async function sendVaultFunding() {
  await readRestrictedEscrow();
  const priorDeposit = evidence.transactions.find((tx) => tx.label === "fund V4 net debtor with exact 0.030000 tUSD8 residual");
  if (priorDeposit) {
    const approval = evidence.transactions.find((tx) => tx.label === "approve exact V4 clearing residual");
    const states = await Promise.all(businesses.map(async (business) => ({
      token: await publicClient.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [business.vault] }),
      free: await publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "freeCash", args: [BigInt(business.id)] }),
    })));
    if (!approval || states[0].token !== 30_000n || states[1].token !== 0n || states[2].token !== 0n
      || states[0].free !== 30_000n || states[1].free !== 0n || states[2].free !== 0n) {
      throw new Error("Previously recorded V4 residual funding does not match live 30,000/0/0 vault cash");
    }
    evidence.treasuryReshape.residualFunding = { businessId: 1, from: businesses[0].owner, amountUnits: "30000",
      tokenApprovalTxHash: approval.hash, txHash: priorDeposit.hash, priorVaultBalanceUnits: "0", balanceAfterDepositUnits: "30000",
      freeCashBeforeObligations: states.map((state) => state.free.toString()) };
    await save();
    return;
  }
  for (const business of businesses) {
    const exposure = await publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "businessExposure", args: [BigInt(business.id)] });
    const reserved = await publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "reservedImmediate", args: [BigInt(business.id)] });
    if (BigInt(exposure[0]) !== 0n || BigInt(exposure[1]) !== 0n || reserved !== 0n) throw new Error(`Business ${business.id} has V4 exposure or immediate reservation`);
    const balance = await publicClient.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [business.vault] });
    if (balance > 0n) {
      const tx = await write(`clear V4 vault ${business.id} to establish liquidity test`, business.ownerAccount, business.vault, vaultAbi, "withdrawFree", [business.owner, balance]);
      evidence.treasuryReshape.withdrawals.push({ businessId: business.id, amountUnits: balance.toString(), hash: tx.hash }); await save();
    }
    const after = await publicClient.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [business.vault] });
    if (after !== 0n) throw new Error(`Business ${business.id} vault did not reach zero before residual funding`);
  }
  const debtor = businesses[0]; const amount = 30_000n;
  const allowance = await publicClient.readContract({ address: token, abi: tokenAbi, functionName: "allowance", args: [debtor.owner, debtor.vault] });
  if (allowance !== 0n) {
    await write("reset V4 residual allowance", debtor.ownerAccount, token, tokenAbi, "approve", [debtor.vault, 0n]);
  }
  const approval = await write("approve exact V4 clearing residual", debtor.ownerAccount, token, tokenAbi, "approve", [debtor.vault, amount]);
  const deposit = await write("fund V4 net debtor with exact 0.030000 tUSD8 residual", debtor.ownerAccount, debtor.vault, vaultAbi, "deposit", [amount]);
  const states = await Promise.all(businesses.map(async (business) => [
    await publicClient.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [business.vault] }),
    await publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "freeCash", args: [BigInt(business.id)] }),
  ]));
  const balances = states.map((state) => state[0]);
  const free = states.map((state) => state[1]);
  if (balances[0] !== amount || balances[1] !== 0n || balances[2] !== 0n || free[0] !== amount || free[1] !== 0n || free[2] !== 0n) {
    throw new Error("V4 liquidity test balances do not equal debtor residual 30,000 and zero for other enterprises");
  }
  evidence.treasuryReshape.residualFunding = { businessId: 1, from: debtor.owner, amountUnits: amount.toString(), tokenApprovalTxHash: approval.hash, txHash: deposit.hash,
    priorVaultBalanceUnits: "0", balanceAfterDepositUnits: amount.toString(), freeCashBeforeObligations: ["30000", "0", "0"] };
  await save();
}

await save();
await sendVaultFunding();

const migrationDeposits = migration.businessTreasuries.map((business) => {
  const deposit = business.transactions.find((item) => item.action === "deposit");
  return { businessId: business.businessId, owner: business.owner.toLowerCase(), vault: business.newVault.toLowerCase(), amountUnits: BigInt(business.amountUnits), txHash: deposit.hash };
});
const csvRows = [
  "date,category,amount,description",
  ...migrationDeposits.map((item) => `2026-12-10,treasury,${(Number(item.amountUnits) / 1_000_000).toFixed(2)},V4 treasury deposit ${item.txHash}`),
];
const normalizationInput = csvRows.join("\n") + "\n";
const analyticsInput = normalizationInput;
if (restrictedOrderId) {
  const { order } = await readRestrictedEscrow();
  const normalizationInputHash = viem.keccak256(viem.stringToHex(normalizationInput));
  if (order[10].toLowerCase() !== normalizationInputHash.toLowerCase() || Number(order[2]) !== 1) {
    throw new Error("The restricted customer report does not authorize the exact normalization input and provider");
  }
  evidence.reportDependency = { orderId: restrictedOrderId, providerBusinessId: 1, supplierBusinessId: 2, normalizationInputHash };
  await save();
}

const assuranceTransactions = [];
const assuranceTransfers = [];
const assuranceJournals = [];
const assuranceBalanceEffects = [];
for (const item of migrationDeposits) {
  const [receipt, transaction] = await Promise.all([
    publicClient.getTransactionReceipt({ hash: item.txHash }),
    publicClient.getTransaction({ hash: item.txHash }),
  ]);
  const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
  if (receipt.status !== "success" || block.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) {
    throw new Error(`Migration deposit ${item.txHash} is not a successful canonical receipt`);
  }
  const transfer = receipt.logs.map((log) => {
    if (log.address.toLowerCase() !== token.toLowerCase()) return null;
    try { return viem.decodeEventLog({ abi: tokenAbi, data: log.data, topics: log.topics }); } catch { return null; }
  }).find((event) => event?.eventName === "Transfer" && event.args.from.toLowerCase() === item.owner && event.args.to.toLowerCase() === item.vault && event.args.amount === item.amountUnits);
  if (!transfer) throw new Error(`Migration deposit ${item.txHash} has no matching canonical tUSD8 Transfer event`);
  const beforeUnits = await publicClient.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [item.vault], blockNumber: receipt.blockNumber - 1n });
  const afterUnits = await publicClient.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [item.vault], blockNumber: receipt.blockNumber });
  const beforeCents = beforeUnits / 10_000n;
  const afterCents = afterUnits / 10_000n;
  const expectedCents = item.amountUnits / 10_000n;
  if (beforeUnits % 10_000n !== 0n || afterUnits % 10_000n !== 0n || item.amountUnits % 10_000n !== 0n || afterCents - beforeCents !== expectedCents) {
    throw new Error(`Migration deposit ${item.txHash} does not reconcile to a whole-cent tUSD8 balance effect`);
  }
  const id = `v4-deposit-${item.businessId}`;
  const amountCents = Number(expectedCents);
  assuranceTransactions.push({ id, amountCents, receiptStatus: "success", canonical: true, txHash: item.txHash });
  assuranceTransfers.push({ transactionId: id, from: item.owner, to: item.vault, amountCents, canonical: true });
  assuranceJournals.push({ transactionId: id, debitCents: amountCents, creditCents: amountCents });
  assuranceBalanceEffects.push({ transactionId: id, beforeCents: Number(beforeCents), afterCents: Number(afterCents), expectedDeltaCents: amountCents });
  if (transaction.hash.toLowerCase() !== item.txHash.toLowerCase()) throw new Error(`Unexpected migration transaction lookup for ${item.txHash}`);
}
const assuranceInput = JSON.stringify({
  unit: "tUSD8 base unit; amountCents is decimal cents for USD-pegged tUSD8",
  transactions: assuranceTransactions,
  transferEvents: assuranceTransfers,
  journals: assuranceJournals,
  balanceEffects: assuranceBalanceEffects,
});
const jobs = [
  { debtor: 1, creditor: 2, serviceId: "normalize-csv", amountUnits: "45000", input: normalizationInput, inputType: "csv" },
  { debtor: 2, creditor: 3, serviceId: "assurance-check", amountUnits: "25000", input: assuranceInput, inputType: "json" },
  { debtor: 3, creditor: 1, serviceId: "operating-report", amountUnits: "15000", input: analyticsInput, inputType: "csv" },
];
const nowSec = Math.floor(Date.now() / 1000);
for (let index = 0; index < jobs.length; index++) {
  const plan = jobs[index];
  const debtor = businesses[plan.debtor - 1]; const creditor = businesses[plan.creditor - 1];
  const purchaseId = viem.keccak256(viem.stringToHex(`${evidence.runId}:purchase:${plan.debtor}:${plan.creditor}:${plan.serviceId}`));
  const existing = evidence.purchases.find((item) => item.purchaseId.toLowerCase() === purchaseId.toLowerCase());
  const record = existing ?? { purchaseId, debtorBusinessId: plan.debtor, creditorBusinessId: plan.creditor, serviceId: plan.serviceId,
    amountUnits: plan.amountUnits, inputHash: viem.keccak256(viem.stringToHex(plan.input)), inputType: plan.inputType, inputDigest: createHash("sha256").update(plan.input).digest("hex"),
    runId: evidence.runId, commitTx: null, supplierAcceptanceTx: null, deliveryTx: null, debtorAcceptanceTx: null, jobId: null, outputDigest: null, artifactDigests: [] };
  if (!existing) { evidence.purchases.push(record); await save(); }
  let state = await readPurchase(purchaseId);
  if (BigInt(state.amount) === 0n) {
    const acceptBy = BigInt(nowSec + 7200); const deliveryDeadline = BigInt(nowSec + 14400); const acceptanceWindow = BigInt(7200); const dueDate = BigInt(nowSec + 86400);
    const tx = await write(`commit V4 purchase ${plan.debtor}->${plan.creditor} ${plan.serviceId}`, debtor.operatorAccount, kernel, kernelAbi, "commitPurchaseV2", [purchaseId, BigInt(plan.debtor), BigInt(plan.creditor), BigInt(plan.amountUnits), acceptBy, deliveryDeadline, acceptanceWindow, dueDate, serviceIds[plan.serviceId], record.inputHash, false]);
    record.commitTx = tx.hash; record.acceptBy = acceptBy.toString(); record.deliveryDeadline = deliveryDeadline.toString(); record.acceptanceWindow = acceptanceWindow.toString(); record.dueDate = dueDate.toString(); await save();
    state = await readPurchase(purchaseId);
  }
  if (Number(state.status) === 1) {
    const tx = await write(`supplier ${plan.creditor} accepts V4 purchase ${plan.serviceId}`, creditor.ownerAccount, kernel, kernelAbi, "acceptPurchase", [purchaseId]);
    record.supplierAcceptanceTx = tx.hash; await save();
  }
  const bearer = await session(debtor.ownerAccount);
  const idempotencyKey = `v4-${evidence.runId}-${plan.debtor}-${plan.serviceId}`;
  let workflow = await api("/v1/jobs/purchase", "POST", { purchaseId, input: plan.input, inputType: plan.inputType }, bearer, idempotencyKey);
  record.jobId = workflow.jobId ?? record.jobId;
  record.workflowState = workflow.state;
  record.outputDigest = workflow.outputDigest ?? record.outputDigest;
  await save();
  for (let attempt = 0; attempt < 60 && workflow.state !== "completed"; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    workflow = await api(`/v1/purchases/${purchaseId}/workflow`, "GET", undefined, bearer);
    record.workflowState = workflow.state;
    record.jobId = workflow.jobId ?? record.jobId;
    record.outputDigest = workflow.outputDigest ?? record.outputDigest;
    await save();
  }
  if (workflow.state !== "completed" || workflow.delivery?.canonical !== true || !workflow.jobId || !workflow.outputDigest) throw new Error(`Supplier service workflow did not complete canonically after recovery polling: ${JSON.stringify(workflow)}`);
  record.jobId = workflow.jobId; record.outputDigest = workflow.outputDigest; record.deliveryTx = workflow.delivery.transactionHash; record.deliveryBlock = workflow.delivery.blockNumber;
  record.artifactDigests = workflow.artifacts.map((artifact) => ({ id: artifact.id, digest: artifact.digest, contentType: artifact.contentType, artifactUrl: artifact.artifactUrl }));
  for (const artifact of workflow.artifacts) {
    const stored = await api(artifact.artifactUrl, "GET", undefined, bearer);
    const name = artifact.id.replace(/[^a-zA-Z0-9._-]/g, "_");
    await fs.mkdir("evidence/v4-commercial-artifacts", { recursive: true });
    await fs.writeFile(`evidence/v4-commercial-artifacts/${name}.json`, `${JSON.stringify(stored, null, 2)}\n`);
  }
  if (!evidence.transactions.some((tx) => tx.hash.toLowerCase() === record.deliveryTx.toLowerCase())) {
    const deliveryTx = await publicClient.getTransaction({ hash: record.deliveryTx }); const receipt = await publicClient.getTransactionReceipt({ hash: record.deliveryTx });
    evidence.transactions.push({ label: `supplier ${plan.creditor} canonical PurchaseDelivered ${plan.serviceId}`, hash: record.deliveryTx, from: deliveryTx.from, to: deliveryTx.to, calldata: deliveryTx.input,
      blockNumber: Number(receipt.blockNumber), blockHash: receipt.blockHash, gasUsed: receipt.gasUsed.toString(), effectiveGasPrice: receipt.effectiveGasPrice?.toString(), functionName: "deliverPurchase", args: [purchaseId, `0x${workflow.outputDigest}`] });
  }
  await save();
  state = await readPurchase(purchaseId);
  if (Number(state.status) === 3) {
    const tx = await write(`debtor ${plan.debtor} accepts V4 delivered ${plan.serviceId}`, debtor.operatorAccount, kernel, kernelAbi, "acceptDeliveredPurchase", [purchaseId]);
    record.debtorAcceptanceTx = tx.hash; await save();
  }
  const after = await readPurchase(purchaseId);
  if (Number(after.status) !== 4 || BigInt(after.amount) !== BigInt(plan.amountUnits)) throw new Error(`V4 purchase ${purchaseId} is not an accepted deferred obligation`);
  record.status = "Accepted"; record.deliveryHash = after.deliveryHash; await save();
}

const purchaseIds = evidence.purchases.map((item) => item.purchaseId.toLowerCase()).sort((a, b) => BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
const salt = `0x${randomBytes(32).toString("hex")}`;
const expiry = BigInt(Math.floor(Date.now() / 1000) + 7200);
const batchHash = await publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "hashBatch", args: [purchaseIds, expiry, salt] });
const beforeTokenBalances = await Promise.all(businesses.map((business) => publicClient.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [business.vault] })));
const beforeFreeBalances = await Promise.all(businesses.map((business) => publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "freeCash", args: [BigInt(business.id)] })));
if (beforeTokenBalances[0] !== 30_000n || beforeTokenBalances[1] !== 0n || beforeTokenBalances[2] !== 0n || beforeFreeBalances[0] !== 30_000n || beforeFreeBalances[1] !== 0n || beforeFreeBalances[2] !== 0n) throw new Error("Pre-clearing available liquidity is not 30,000/0/0 units");
for (const item of evidence.purchases) {
  const amount = BigInt(item.amountUnits);
  try {
    await publicClient.call({ account: businesses[item.debtorBusinessId - 1].operatorAccount, to: kernel, data: viem.encodeFunctionData({ abi: kernelAbi, functionName: "settleDirect", args: [item.purchaseId] }) });
    throw new Error(`Direct settlement unexpectedly succeeded for ${item.purchaseId}`);
  } catch (error) {
    if (error.message.startsWith("Direct settlement unexpectedly")) throw error;
    evidence.revertedDirectSettlementSimulations.push({ purchaseId: item.purchaseId, debtorBusinessId: item.debtorBusinessId, amountUnits: amount.toString(), error: error.shortMessage ?? error.message });
  }
}
await save();
for (const businessId of [1, 2, 3]) {
  const business = businesses[businessId - 1];
  const tx = await write(`clearing approval business ${businessId}`, business.ownerAccount, kernel, kernelAbi, "approveBatch", [purchaseIds, expiry, salt]);
  evidence.clearing = { ...(evidence.clearing ?? {}), batchHash, expiry: expiry.toString(), salt, approvals: [...(evidence.clearing?.approvals ?? []), { businessId, txHash: tx.hash }] }; await save();
}
await readRestrictedEscrow();
const execute = await write("execute V4 atomic net settlement batch", businesses[0].ownerAccount, kernel, kernelAbi, "executeBatch", [purchaseIds, expiry, salt]);
const escrowBefore = await readRestrictedEscrow(execute.receipt.blockNumber - 1n);
const escrowAfter = await readRestrictedEscrow(execute.receipt.blockNumber);
if (escrowBefore.units !== escrowAfter.units || JSON.stringify(escrowBefore.order) !== JSON.stringify(escrowAfter.order)) {
  throw new Error("Atomic clearing changed the restricted customer order");
}
const afterBalances = await Promise.all(businesses.map((business) => publicClient.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [business.vault] })));
const afterFreeBalances = await Promise.all(businesses.map((business) => publicClient.readContract({ address: kernel, abi: kernelAbi, functionName: "freeCash", args: [BigInt(business.id)] })));
if (afterBalances[0] !== 0n || afterBalances[1] !== 20_000n || afterBalances[2] !== 10_000n || afterFreeBalances[0] !== 0n || afterFreeBalances[1] !== 20_000n || afterFreeBalances[2] !== 10_000n) throw new Error("Post-settlement V4 balances do not conserve 30,000 units");
evidence.clearing = {
  ...evidence.clearing, batchHash, expiry: expiry.toString(), salt, executeTx: execute.hash, executeBlock: Number(execute.receipt.blockNumber),
  beforeBlock: Number(execute.receipt.blockNumber) - 1,
  obligations: evidence.purchases.map((item) => ({ id: item.purchaseId, debtorBusinessId: item.debtorBusinessId, creditorBusinessId: item.creditorBusinessId,
    amountUnits: item.amountUnits, statusBefore: "Accepted", serviceId: item.serviceId, jobId: item.jobId, artifactDigest: item.outputDigest })).sort((a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1),
  grossUnits: "85000", residualUnits: "30000", transferVolumeReductionUnits: "55000", fullSettlementLiquidityUnits: "85000", restrictedEscrowUnits: escrowAfter.units.toString(),
  ...(restrictedOrderId ? { restrictedOrderId, restrictedEscrowBefore: escrowBefore.units.toString(),
    restrictedEscrowAfter: escrowAfter.units.toString(), restrictedOrderBefore: escrowBefore.order,
    restrictedOrderAfter: escrowAfter.order } : {}),
  beforeVaultBalances: businesses.map((business, index) => ({ businessId: business.id, units: beforeTokenBalances[index].toString() })),
  afterVaultBalances: businesses.map((business, index) => ({ businessId: business.id, units: afterBalances[index].toString() })),
  residualFunding: { businessId: 1, from: businesses[0].owner, txHash: evidence.treasuryReshape.residualFunding.txHash, amountUnits: "30000",
    priorVaultBalanceUnits: "0", balanceAfterDepositUnits: "30000", tokenApprovalTxHash: evidence.treasuryReshape.residualFunding.tokenApprovalTxHash },
  purchases: evidence.purchases.map((item) => ({ purchaseId: item.purchaseId, status: item.status, amountUnits: item.amountUnits, inputHash: item.inputHash, outputDigest: item.outputDigest, jobId: item.jobId })),
  afterFreeCash: afterFreeBalances.map(String),
};
evidence.completedAt = new Date().toISOString();
evidence.conservation = beforeTokenBalances.reduce((sum, value) => sum + value, 0n) === afterBalances.reduce((sum, value) => sum + value, 0n);
await save();
console.log(JSON.stringify({ runId: evidence.runId, purchases: evidence.purchases.map(({ purchaseId, debtorBusinessId, creditorBusinessId, serviceId, amountUnits, jobId, outputDigest }) => ({ purchaseId, debtorBusinessId, creditorBusinessId, serviceId, amountUnits, jobId, outputDigest })), clearing: { batchHash, executeTx: execute.hash, grossUnits: "85000", residualUnits: "30000", before: beforeTokenBalances.map(String), after: afterBalances.map(String), conservation: evidence.conservation, directSettlementFailures: evidence.revertedDirectSettlementSimulations.length } }));
