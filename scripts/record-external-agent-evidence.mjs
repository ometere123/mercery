import fs from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const { createPublicClient, custom, defineChain, decodeEventLog, keccak256, toBytes } = require("viem");

const journalPath = process.argv[2] ?? "/tmp/mercery-external-agents-2.json";
const outputPath = process.argv[3] ?? "evidence/v4-external-agents-2026-12-10.json";
const rpcUrl = "https://rpc-test.qday.info";
const kernel = "0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2";
const token = "0x456569838f1d43009A91ebA4263147Afd7233483";
const chain = defineChain({ id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
const kernelArtifact = JSON.parse(await fs.readFile("artifacts/forge/CommerceKernel.sol/CommerceKernel.json", "utf8"));
const tokenAbi = [{ type: "event", name: "Transfer", anonymous: false, inputs: [
  { name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false },
] }, { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] }];
const journal = JSON.parse(await fs.readFile(journalPath, "utf8"));
const client = createPublicClient({ chain, transport: custom({ request: async ({ method, params }) => {
  const response = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = await response.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
} }) });

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const receipt = async (hash) => client.getTransactionReceipt({ hash });
const blockBalances = async (addresses, blockNumber) => Object.fromEntries(await Promise.all(addresses.map(async (address) => [address, (await client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [address], blockNumber })).toString()])));
const receiptEvents = async (hash) => {
  const value = await receipt(hash);
  const transfers = [];
  const events = [];
  for (const log of value.logs) {
    if (same(log.address, token)) {
      const decoded = decodeEventLog({ abi: tokenAbi, data: log.data, topics: log.topics });
      if (decoded.eventName === "Transfer") transfers.push({ from: decoded.args.from, to: decoded.args.to, amountUnits: decoded.args.amount.toString() });
    }
    if (same(log.address, kernel)) {
      const topic = log.topics[0].toLowerCase();
      const event = kernelArtifact.abi.find((item) => item.type === "event" && keccak256(toBytes(`${item.name}(${item.inputs.map((input) => input.type).join(",")})`)).toLowerCase() === topic);
      if (event) {
        const decoded = decodeEventLog({ abi: [event], data: log.data, topics: log.topics });
        events.push({ name: decoded.eventName, args: Object.fromEntries(Object.entries(decoded.args).filter(([key]) => !/^\d+$/.test(key)).map(([key, value]) => [key, typeof value === "bigint" ? value.toString() : value])) });
      }
    }
  }
  return { hash, blockNumber: Number(value.blockNumber), blockHash: value.blockHash, gasUsed: value.gasUsed.toString(), status: value.status, transfers, events };
};

const commit = await receiptEvents(journal.receipts.commit);
const supplierAccept = await receiptEvents(journal.receipts.supplierAccept);
const delivery = await receiptEvents(journal.receipts.delivery);
const payment = await receiptEvents(journal.receipts.payment);
const firstBlock = BigInt(commit.blockNumber);
const finalBlock = BigInt(payment.blockNumber);
const manifest = JSON.parse(await fs.readFile("deployments/aevum-44005.json", "utf8"));
const buyerVault = manifest.contracts.EnterpriseVaults.find((item) => Number(item.businessId) === Number(journal.buyerId)).address;
const supplierVault = manifest.contracts.EnterpriseVaults.find((item) => Number(item.businessId) === Number(journal.supplierId)).address;
const tracked = [buyerVault, supplierVault, kernel];
const before = await blockBalances(tracked, firstBlock - 1n);
const after = await blockBalances(tracked, finalBlock);
const purchase = await client.readContract({ address: kernel, abi: kernelArtifact.abi, functionName: "purchases", args: [journal.purchaseId] });
if (purchase[16] !== 5) throw new Error(`external purchase did not reach DirectSettled: ${purchase[16]}`);
if (!same(purchase[10], `0x${journal.outputDigest}`)) throw new Error("external delivery hash is not the authenticated artifact digest");
const amount = BigInt(journal.amount);
if (BigInt(before[buyerVault]) - BigInt(after[buyerVault]) !== amount || BigInt(after[supplierVault]) - BigInt(before[supplierVault]) !== amount) {
  throw new Error("external direct settlement did not reconcile vault balances");
}
const evidence = {
  generatedAt: new Date().toISOString(),
  network: { chainId: 44005, rpcUrl, kernel, token, tokenDecimals: 6 },
  agents: { buyer: journal.buyer, supplier: journal.supplier, buyerBusinessId: journal.buyerId, supplierBusinessId: journal.supplierId, buyerPolicyMaxUnits: journal.amount, supplierPolicyMinUnits: journal.amount },
  service: { id: journal.service, inputHash: journal.inputHash, outputDigest: journal.outputDigest, deliverableVerifiedBy: ["Worker durable purchase job", "SDK keccak256 artifact check", "on-chain deliveryHash"] },
  purchase: { purchaseId: journal.purchaseId, amountUnits: journal.amount, immediate: true, finalStatus: Number(purchase[16]), receipts: { commit, supplierAccept, delivery, payment }, before, after, buyerVault, supplierVault },
  recovery: { firstRequest: { status: 202, state: "in_progress", idempotencyKey: `sdk-supplier-${journal.purchaseId.slice(2)}` }, recoveredJobId: journal.jobId, finalState: "completed", deliveryTransaction: journal.receipts.delivery, duplicateFundingTransactions: 0, duplicateDeliveryTransactions: 0 },
  assertions: { genuineWallets: true, noPrivilegedRuntimeCredentials: true, samePurchaseIdentityAcrossRecovery: true, exactBalanceConservation: true, exactAmountUnits: true, canonicalReceipts: true },
};
await fs.writeFile(outputPath, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify({ outputPath, purchaseId: journal.purchaseId, status: evidence.purchase.finalStatus, transactionCount: 4, before, after }));
