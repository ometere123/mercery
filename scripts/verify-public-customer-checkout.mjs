import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const { createPublicClient, defineChain, decodeFunctionData, keccak256, parseEventLogs, toBytes } = require("viem");
const rpcUrl = "https://rpc-test.qday.info";
const evidencePath = "evidence/v4-public-customer-checkout-2026-12-10.json";
const manifestPath = "deployments/aevum-44005.json";
const evidence = JSON.parse(await fs.readFile(evidencePath, "utf8"));
const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
const kernelAbi = JSON.parse(await fs.readFile("deployments/abis/CommerceKernel-v4.json", "utf8"));
const token = manifest.token.address;
const kernel = manifest.contracts.CommerceKernel.address;
const vault = manifest.contracts.EnterpriseVaults.find((row) => row.businessId === evidence.service.providerBusinessId)?.address;
const zero = "0x0000000000000000000000000000000000000000";
const tokenAbi = [
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "value", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "event", name: "Approval", anonymous: false, inputs: [{ indexed: true, name: "owner", type: "address" }, { indexed: true, name: "spender", type: "address" }, { indexed: false, name: "value", type: "uint256" }] },
  { type: "event", name: "Transfer", anonymous: false, inputs: [{ indexed: true, name: "from", type: "address" }, { indexed: true, name: "to", type: "address" }, { indexed: false, name: "value", type: "uint256" }] },
];
const chain = defineChain({ id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
const client = createPublicClient({ chain, transport: require("viem").http(rpcUrl, { timeout: 30_000 }) });
const amount = BigInt(evidence.order.releasedUnits);

function assert(ok, message) { if (!ok) throw new Error(message); }
function equalAddress(left, right) { return String(left).toLowerCase() === String(right).toLowerCase(); }
function fields(value) { return Array.isArray(value) ? value : Object.values(value); }
async function logsInChunks({ address, event, args, fromBlock, toBlock }) {
  const all = [];
  for (let start = fromBlock; start <= toBlock;) {
    const end = start + 999n < toBlock ? start + 999n : toBlock;
    all.push(...await client.getLogs({ address, event, args, fromBlock: start, toBlock: end }));
    start = end + 1n;
  }
  return all;
}
async function balancesAt(blockNumber) {
  const [buyer, kernelToken, escrow, provider] = await Promise.all([
    client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [evidence.buyer], blockNumber }),
    client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [kernel], blockNumber }),
    client.readContract({ address: kernel, abi: kernelAbi, functionName: "totalEscrow", blockNumber }),
    client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [vault], blockNumber }),
  ]);
  return { buyer, kernel: kernelToken, escrow, provider };
}
async function receiptAndTransaction(hash) {
  const [receipt, tx] = await Promise.all([client.getTransactionReceipt({ hash }), client.getTransaction({ hash })]);
  assert(receipt.status === "success", `Receipt failed: ${hash}`);
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  assert(block.hash.toLowerCase() === receipt.blockHash.toLowerCase(), `Receipt is not canonical: ${hash}`);
  return { receipt, tx };
}

assert(await client.getChainId() === 44005 && await client.readContract({ address: token, abi: tokenAbi, functionName: "decimals" }) === 6, "Aevum token network configuration does not match the evidence.");
assert(vault && evidence.chain.kernel.toLowerCase() === kernel.toLowerCase() && evidence.chain.token.toLowerCase() === token.toLowerCase(), "Evidence contract configuration differs from the active manifest.");
assert(evidence.recovery.sameResult && evidence.order.exactRequestBodyReused && evidence.order.originalAndReplayJobIdEqual && evidence.order.originalAndReplayDeliveryTxEqual, "The recovery evidence does not prove stable request and job replay.");
assert(evidence.recovery.firstDurableWorkerResponse.upstreamStatus === 200 && evidence.recovery.firstDurableWorkerResponse.clientStatus === 503, "The recorded interruption did not occur after a completed Worker response.");
assert(evidence.recovery.replayedWorkerResponse.clientStatus === 200, "The post-interruption client replay did not succeed.");
assert(evidence.recovery.sameResult && evidence.recovery.firstDurableWorkerResponse.requestKey === evidence.recovery.replayedWorkerResponse.requestKey, "Recovery did not reuse the original API idempotency key.");
assert(JSON.stringify(evidence.recovery.firstDurableWorkerResponse.requestBody) === JSON.stringify(evidence.recovery.replayedWorkerResponse.requestBody), "Recovery request body changed after interruption.");
assert(evidence.recovery.firstDurableWorkerResponse.jobId === evidence.recovery.replayedWorkerResponse.jobId && evidence.recovery.firstDurableWorkerResponse.outputDigest === evidence.recovery.replayedWorkerResponse.outputDigest && evidence.recovery.firstDurableWorkerResponse.deliveryTxHash === evidence.recovery.replayedWorkerResponse.deliveryTxHash, "Recovery did not return the original job, artifact, and delivery.");
assert(evidence.order.artifact.verdict === "pass" && evidence.order.artifact.findings.length === 0 && evidence.order.artifact.summary.matchedBalanceEffectCount === 1, "The saved assurance artifact is not the expected passing deliverable.");
assert(evidence.order.outputDigest.toLowerCase().replace(/^0x/, "") === evidence.order.deliveryHash.toLowerCase().replace(/^0x/, ""), "Artifact digest differs from the on-chain delivery digest.");

const receiptHashes = evidence.receipts.map((row) => row.hash.toLowerCase());
assert(receiptHashes.length === 4 && new Set(receiptHashes).size === 4, "Expected unique approval, funding, delivery, and acceptance receipts.");
const [approval, funding, delivery, acceptance] = await Promise.all(receiptHashes.map(receiptAndTransaction));
const [approvalReceipt, fundingReceipt, deliveryReceipt, acceptanceReceipt] = [approval, funding, delivery, acceptance].map((item) => item.receipt);
const [approvalTx, fundingTx, deliveryTx, acceptanceTx] = [approval, funding, delivery, acceptance].map((item) => item.tx);
assert(approvalReceipt.blockNumber <= fundingReceipt.blockNumber && fundingReceipt.blockNumber < deliveryReceipt.blockNumber && deliveryReceipt.blockNumber < acceptanceReceipt.blockNumber, "Public customer lifecycle receipts are out of order.");

const approvalCall = decodeFunctionData({ abi: tokenAbi, data: approvalTx.input });
assert(approvalCall.functionName === "approve" && equalAddress(approvalCall.args[0], kernel) && approvalCall.args[1] === amount, "Customer allowance calldata does not approve the exact purchase amount to the kernel.");
assert(equalAddress(approvalTx.from, evidence.buyer) && equalAddress(approvalTx.to, token), "Allowance receipt is not from the customer to the configured tUSD8 contract.");
const fundingCall = decodeFunctionData({ abi: kernelAbi, data: fundingTx.input });
assert(fundingCall.functionName === "fundOrderWithQuote" && String(fundingCall.args[2]).toLowerCase() === evidence.order.orderId.toLowerCase(), "Funding calldata does not bind the original order ID.");
const terms = fundingCall.args[0];
const termValue = (name, index) => terms[name] ?? terms[index];
assert(equalAddress(termValue("payer", 1), evidence.buyer) && BigInt(termValue("price", 4)) === amount && BigInt(termValue("milestoneAmount", 5)) === 0n && equalAddress(termValue("milestoneRecipient", 6), zero), "Funding calldata terms do not match the payer, amount, and immutable zero milestone recipient.");
assert(equalAddress(fundingTx.from, evidence.buyer) && equalAddress(fundingTx.to, kernel), "Funding receipt is not from the customer to the active kernel.");
const deliveryCall = decodeFunctionData({ abi: kernelAbi, data: deliveryTx.input });
assert(deliveryCall.functionName === "submitDelivery" && String(deliveryCall.args[0]).toLowerCase() === evidence.order.orderId.toLowerCase() && String(deliveryCall.args[1]).toLowerCase() === evidence.order.deliveryHash.toLowerCase(), "Delivery calldata does not bind the recovered order and artifact digest.");
const acceptanceCall = decodeFunctionData({ abi: kernelAbi, data: acceptanceTx.input });
assert(acceptanceCall.functionName === "acceptFinal" && String(acceptanceCall.args[0]).toLowerCase() === evidence.order.orderId.toLowerCase(), "Acceptance calldata does not identify the recovered order.");
assert(equalAddress(acceptanceTx.from, evidence.buyer) && equalAddress(acceptanceTx.to, kernel), "Acceptance receipt is not from the customer to the active kernel.");

const approvalEvent = parseEventLogs({ abi: tokenAbi, logs: approvalReceipt.logs, eventName: "Approval", strict: false }).find((row) => equalAddress(row.args.owner, evidence.buyer) && equalAddress(row.args.spender, kernel) && row.args.value === amount);
const fundedEvent = parseEventLogs({ abi: kernelAbi, logs: fundingReceipt.logs, eventName: "OrderFunded", strict: false }).find((row) => String(row.args.orderId).toLowerCase() === evidence.order.orderId.toLowerCase() && String(row.args.quoteId).toLowerCase() === evidence.order.quoteId.toLowerCase() && row.args.amount === amount);
const customerTransfer = parseEventLogs({ abi: tokenAbi, logs: fundingReceipt.logs, eventName: "Transfer", strict: false }).find((row) => equalAddress(row.args.from, evidence.buyer) && equalAddress(row.args.to, kernel) && row.args.value === amount);
const deliveredEvent = parseEventLogs({ abi: kernelAbi, logs: deliveryReceipt.logs, eventName: "DeliverySubmitted", strict: false }).find((row) => String(row.args.orderId).toLowerCase() === evidence.order.orderId.toLowerCase() && String(row.args.deliveryHash).toLowerCase() === evidence.order.deliveryHash.toLowerCase());
const completedEvent = parseEventLogs({ abi: kernelAbi, logs: acceptanceReceipt.logs, eventName: "OrderCompleted", strict: false }).find((row) => String(row.args.orderId).toLowerCase() === evidence.order.orderId.toLowerCase() && row.args.amount === amount);
const providerTransfer = parseEventLogs({ abi: tokenAbi, logs: acceptanceReceipt.logs, eventName: "Transfer", strict: false }).find((row) => equalAddress(row.args.from, kernel) && equalAddress(row.args.to, vault) && row.args.value === amount);
assert(approvalEvent && fundedEvent && customerTransfer && deliveredEvent && completedEvent && providerTransfer, "Canonical lifecycle receipts are missing an expected approval, funding, delivery, completion, or token-transfer event.");

const latest = await client.getBlockNumber();
const fundingEvents = await logsInChunks({ address: kernel, event: kernelAbi.find((row) => row.type === "event" && row.name === "OrderFunded"), args: { orderId: evidence.order.orderId }, fromBlock: BigInt(manifest.deploymentBlock), toBlock: latest });
const deliveryEvents = await logsInChunks({ address: kernel, event: kernelAbi.find((row) => row.type === "event" && row.name === "DeliverySubmitted"), args: { orderId: evidence.order.orderId }, fromBlock: BigInt(manifest.deploymentBlock), toBlock: latest });
const completionEvents = await logsInChunks({ address: kernel, event: kernelAbi.find((row) => row.type === "event" && row.name === "OrderCompleted"), args: { orderId: evidence.order.orderId }, fromBlock: BigInt(manifest.deploymentBlock), toBlock: latest });
assert(fundingEvents.length === 1 && equalAddress(fundingEvents[0].transactionHash, evidence.order.fundingTxHash), "The chain contains a duplicate or mismatched funding event for this order.");
assert(deliveryEvents.length === 1 && equalAddress(deliveryEvents[0].transactionHash, evidence.order.deliveryTxHash), "The chain contains a duplicate or mismatched delivery event for this order.");
assert(completionEvents.length === 1 && equalAddress(completionEvents[0].transactionHash, evidence.order.acceptanceTxHash), "The chain contains a duplicate or mismatched completion event for this order.");

const [orderValue, quoteValue, fundedBefore, fundedAfter, acceptedBefore, acceptedAfter, currentEscrow, currentKernelToken, decimals, runtime] = await Promise.all([
  client.readContract({ address: kernel, abi: kernelAbi, functionName: "orders", args: [evidence.order.orderId] }),
  client.readContract({ address: kernel, abi: kernelAbi, functionName: "quotes", args: [evidence.order.quoteId] }),
  balancesAt(fundingReceipt.blockNumber - 1n), balancesAt(fundingReceipt.blockNumber),
  balancesAt(acceptanceReceipt.blockNumber - 1n), balancesAt(acceptanceReceipt.blockNumber),
  client.readContract({ address: kernel, abi: kernelAbi, functionName: "totalEscrow" }),
  client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [kernel] }),
  client.readContract({ address: token, abi: tokenAbi, functionName: "decimals" }),
  client.getCode({ address: kernel }),
]);
const order = fields(orderValue); const quote = fields(quoteValue);
assert(BigInt(order[3]) === amount && BigInt(order[4]) === 0n && equalAddress(order[5], zero) && BigInt(order[6]) === amount && BigInt(order[7]) === 0n && String(order[11]).toLowerCase() === evidence.order.deliveryHash.toLowerCase() && Number(order[13]) === 4, "Current immutable order state is not Completed with exact release and zero refund.");
assert(equalAddress(quote[1], evidence.buyer) && String(quote[3]).toLowerCase() === evidence.order.inputHash.toLowerCase() && BigInt(quote[4]) === amount && Boolean(quote[10]), "Canonical signed quote state does not match payer, request digest, amount, and funded flag.");
assert(BigInt(fundedBefore.buyer) - BigInt(fundedAfter.buyer) === amount && BigInt(fundedAfter.kernel) - BigInt(fundedBefore.kernel) === amount && BigInt(fundedAfter.escrow) - BigInt(fundedBefore.escrow) === amount, "Block-specific funding balances do not conserve the exact tUSD8 amount.");
assert(BigInt(acceptedBefore.kernel) - BigInt(acceptedAfter.kernel) === amount && BigInt(acceptedAfter.provider) - BigInt(acceptedBefore.provider) === amount && BigInt(acceptedBefore.escrow) - BigInt(acceptedAfter.escrow) === amount, "Block-specific final acceptance balances do not conserve the exact tUSD8 amount.");
assert(currentEscrow === 0n && currentKernelToken === 0n && BigInt(acceptedAfter.provider) === BigInt(acceptedBefore.provider) + amount && decimals === 6, "Current kernel liabilities or provider balance do not reconcile.");
assert(keccak256(toBytes(runtime)).toLowerCase() === manifest.contracts.CommerceKernel.runtimeKeccak256.toLowerCase(), "Active kernel runtime differs from the deployment manifest.");
for (const [i, row] of evidence.receipts.entries()) {
  const actual = [approvalReceipt, fundingReceipt, deliveryReceipt, acceptanceReceipt][i];
  assert(actual.gasUsed.toString() === row.gasUsed && (actual.effectiveGasPrice ?? 0n).toString() === row.effectiveGasPrice && (actual.gasUsed * (actual.effectiveGasPrice ?? 0n)).toString() === row.gasCostWei, `Recorded gas evidence differs from receipt ${row.hash}.`);
}

const report = {
  checkedAt: new Date().toISOString(),
  chainId: 44005,
  verifier: "scripts/verify-public-customer-checkout.mjs",
  kernelRuntimeKeccak256: keccak256(toBytes(runtime)),
  orderId: evidence.order.orderId,
  jobId: evidence.order.jobId,
  artifactDigest: evidence.order.outputDigest,
  recoveredRequestAttempts: evidence.order.recoveryAttemptCount,
  recovery: {
    interruptedClientStatus: evidence.recovery.firstDurableWorkerResponse.clientStatus,
    committedWorkerStatus: evidence.recovery.firstDurableWorkerResponse.upstreamStatus,
    replayClientStatus: evidence.recovery.replayedWorkerResponse.clientStatus,
    sameIdempotencyKey: evidence.recovery.firstDurableWorkerResponse.requestKey === evidence.recovery.replayedWorkerResponse.requestKey,
    requestBodySha256: createHash("sha256").update(JSON.stringify(evidence.recovery.firstDurableWorkerResponse.requestBody)).digest("hex"),
    sameJobAndDelivery: evidence.recovery.firstDurableWorkerResponse.jobId === evidence.recovery.replayedWorkerResponse.jobId && evidence.recovery.firstDurableWorkerResponse.deliveryTxHash === evidence.recovery.replayedWorkerResponse.deliveryTxHash,
  },
  transactions: evidence.receipts.map((row) => ({ hash: row.hash, gasUsed: row.gasUsed, gasCostWei: row.gasCostWei, canonicalSuccess: true })),
  uniqueCanonicalEvents: { OrderFunded: fundingEvents.length, DeliverySubmitted: deliveryEvents.length, OrderCompleted: completionEvents.length },
  balances: {
    beforeFunding: Object.fromEntries(Object.entries(fundedBefore).map(([key, value]) => [key, value.toString()])),
    afterFunding: Object.fromEntries(Object.entries(fundedAfter).map(([key, value]) => [key, value.toString()])),
    beforeAcceptance: Object.fromEntries(Object.entries(acceptedBefore).map(([key, value]) => [key, value.toString()])),
    afterAcceptance: Object.fromEntries(Object.entries(acceptedAfter).map(([key, value]) => [key, value.toString()])),
    currentKernelTokenUnits: currentKernelToken.toString(), currentEscrowUnits: currentEscrow.toString(),
  },
  finalOrderState: { status: Number(order[13]), releasedUnits: String(order[6]), refundedUnits: String(order[7]) },
  cashConserved: true,
};
await fs.writeFile("evidence/v4-public-customer-checkout-verification-2026-12-10.json", `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ verified: true, orderId: evidence.order.orderId, jobId: evidence.order.jobId, artifactDigest: evidence.order.outputDigest, transactionCount: evidence.receipts.length, latestBlock: Number(latest) }));
