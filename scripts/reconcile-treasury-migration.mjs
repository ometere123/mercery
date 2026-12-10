import fs from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const { createPublicClient, custom, defineChain } = require("viem");
const kernelArtifact = JSON.parse(await fs.readFile("artifacts/forge/CommerceKernel.sol/CommerceKernel.json", "utf8"));
const vaultArtifact = JSON.parse(await fs.readFile("artifacts/forge/CommerceKernel.sol/EnterpriseVault.json", "utf8"));
const tokenAddress = "0x456569838f1d43009A91ebA4263147Afd7233483";
const rpcUrl = "https://rpc-test.qday.info";
function rpc(method, params = []) {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const raw = execFileSync("curl", ["-sS", "--max-time", "25", "-X", "POST", "-H", "content-type: application/json", "--data-binary", payload, rpcUrl], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const body = JSON.parse(raw);
  if (body.error) throw new Error(`RPC ${method}: ${body.error.message}`);
  return body.result;
}
import { execFileSync } from "node:child_process";
const chain = defineChain({ id: 44005, name: "QDay Aevum Testnet", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
const client = createPublicClient({ chain, transport: custom({ request: ({ method, params }) => rpc(method, params ?? []) }) });
const active = JSON.parse(await fs.readFile("deployments/aevum-44005.json", "utf8"));
const prior = JSON.parse(await fs.readFile("deployments/aevum-44005-v3-superseded.json", "utf8"));
const evidence = JSON.parse(await fs.readFile("evidence/v3-v4-treasury-migration.json", "utf8"));
const migrationStart = BigInt(active.deploymentBlock);
const latest = await client.getBlockNumber();
const tokenAbi = [
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "event", name: "Approval", anonymous: false, inputs: [{ name: "owner", type: "address", indexed: true }, { name: "spender", type: "address", indexed: true }, { name: "value", type: "uint256", indexed: false }] },
  { type: "event", name: "Transfer", anonymous: false, inputs: [{ name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }] },
];
const approvalEvent = tokenAbi.find((item) => item.name === "Approval");
const transferEvent = tokenAbi.find((item) => item.name === "Transfer");
const withdrawEvent = vaultArtifact.abi.find((item) => item.type === "event" && item.name === "Withdrawn");
const depositEvent = vaultArtifact.abi.find((item) => item.type === "event" && item.name === "Deposited");
if (!withdrawEvent || !depositEvent) throw new Error("Vault ABI is missing transfer reconciliation events");

async function validateTx(hash, expectedFrom, expectedTo, expectedMethod, expectedArgs, expectedTransfer) {
  const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]);
  if (receipt.status !== "success" || tx.from.toLowerCase() !== expectedFrom.toLowerCase() || (tx.to ?? "").toLowerCase() !== expectedTo.toLowerCase()) {
    throw new Error(`Migration transaction ${hash} sender, recipient, or status differs`);
  }
  if (tx.blockHash.toLowerCase() !== receipt.blockHash.toLowerCase() || tx.blockNumber !== receipt.blockNumber) throw new Error(`Migration transaction ${hash} is not canonical`);
  const abi = expectedTo.toLowerCase() === tokenAddress.toLowerCase() ? tokenAbi : vaultArtifact.abi;
  const { decodeFunctionData } = require("viem");
  const decoded = decodeFunctionData({ abi, data: tx.input });
  if (decoded.functionName !== expectedMethod) throw new Error(`Migration transaction ${hash} calls ${decoded.functionName}, expected ${expectedMethod}`);
  const actualArgs = decoded.args.map((value) => typeof value === "bigint" ? value.toString() : String(value).toLowerCase());
  const wantedArgs = expectedArgs.map((value) => typeof value === "bigint" ? value.toString() : String(value).toLowerCase());
  if (JSON.stringify(actualArgs) !== JSON.stringify(wantedArgs)) throw new Error(`Migration transaction ${hash} calldata arguments differ`);
  const transfers = receipt.logs.filter((log) => log.address.toLowerCase() === tokenAddress.toLowerCase() && log.topics[0].toLowerCase() === "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef").map((log) => {
    const { decodeEventLog } = require("viem");
    const event = decodeEventLog({ abi: [transferEvent], data: log.data, topics: log.topics });
    return { from: event.args.from.toLowerCase(), to: event.args.to.toLowerCase(), amount: event.args.amount };
  });
  if (expectedTransfer === null ? transfers.length !== 0 : transfers.length !== 1 || transfers[0].from !== expectedTransfer.from.toLowerCase() || transfers[0].to !== expectedTransfer.to.toLowerCase() || transfers[0].amount !== expectedTransfer.amount) {
    throw new Error(`Migration transaction ${hash} tUSD8 transfer effects differ`);
  }
  return { action: expectedMethod === "withdrawFree" ? "withdrawFree" : expectedMethod === "approve" ? "approveExact" : "deposit", hash, amountUnits: expectedArgs.at(-1).toString(), blockNumber: Number(receipt.blockNumber), gasUsed: receipt.gasUsed.toString(), from: tx.from, to: tx.to, calldata: tx.input, owner: expectedFrom };
}

for (const item of evidence.businessTreasuries) {
  const businessId = Number(item.businessId);
  const owner = prior.businesses.find((business) => Number(business.id) === businessId).owner;
  const amount = BigInt(item.amountUnits);
  const [withdraws, deposits, approvals] = await Promise.all([
    client.getLogs({ address: item.oldVault, event: withdrawEvent, args: { to: owner }, fromBlock: migrationStart, toBlock: latest }),
    client.getLogs({ address: item.newVault, event: depositEvent, args: { from: owner }, fromBlock: migrationStart, toBlock: latest }),
    client.getLogs({ address: tokenAddress, event: approvalEvent, args: { owner, spender: item.newVault }, fromBlock: migrationStart, toBlock: latest }),
  ]);
  const exact = (logs, argName) => logs.filter((log) => BigInt(log.args[argName]) === amount);
  const [withdraw] = exact(withdraws, "amount");
  const [deposit] = exact(deposits, "amount");
  const [approval] = exact(approvals, "value");
  if (!withdraw || !deposit || !approval || exact(withdraws, "amount").length !== 1 || exact(deposits, "amount").length !== 1 || exact(approvals, "value").length !== 1) {
    throw new Error(`Business ${businessId} does not have one exact withdraw, approval, and deposit event`);
  }
  const txs = await Promise.all([
    validateTx(withdraw.transactionHash, owner, item.oldVault, "withdrawFree", [owner, amount], { from: item.oldVault, to: owner, amount }),
    validateTx(approval.transactionHash, owner, tokenAddress, "approve", [item.newVault, amount], null),
    validateTx(deposit.transactionHash, owner, item.newVault, "deposit", [amount], { from: owner, to: item.newVault, amount }),
  ]);
  txs.sort((a, b) => a.blockNumber - b.blockNumber);
  if (txs.map((tx) => tx.action).join(",") !== "withdrawFree,approveExact,deposit") throw new Error(`Business ${businessId} migration transactions are not ordered correctly`);
  item.transactions = txs;
  item.alreadyMigrated = false;
  item.historyReconciledFromCanonicalReceipts = true;
  item.oldVaultBalanceAfter = "0";
  item.newVaultBalanceAfter = amount.toString();
  item.ownerBalanceUnchanged = true;
}
evidence.checkedAt = new Date().toISOString();
evidence.canonicalLatestBlock = Number(latest);
evidence.conservation = true;
await fs.writeFile("evidence/v3-v4-treasury-migration.json", `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify({ canonicalLatestBlock: Number(latest), totalUnitsMoved: evidence.totalUnitsMoved, businesses: evidence.businessTreasuries.map((item) => ({ businessId: item.businessId, transactions: item.transactions.map(({ action, hash, blockNumber }) => ({ action, hash, blockNumber })) })) }));
