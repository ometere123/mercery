import fs from "node:fs";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const viem = require("viem");
const evidence = JSON.parse(fs.readFileSync(new URL("../evidence/live-legacy-refund.json", import.meta.url), "utf8"));
const rpcUrl = process.env.RPC_URL ?? "https://rpc-test.qday.info";
const kernelAbi = JSON.parse(fs.readFileSync(new URL("../artifacts/forge/CommerceKernel.sol/CommerceKernel.json", import.meta.url), "utf8")).abi;
const kernel = evidence.kernel.toLowerCase();
const token = evidence.token.toLowerCase();
const customer = evidence.sender.toLowerCase();
const amount = BigInt(evidence.amountBaseUnits);
const topic = (signature) => viem.keccak256(viem.toBytes(signature)).toLowerCase();
const provider = { request: async ({ method, params = [] }) => {
  const raw = execFileSync("curl", ["-fsS", "--max-time", "35", "-H", "content-type: application/json",
    "-d", JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), rpcUrl], { encoding: "utf8" });
  const response = JSON.parse(raw);
  if (response.error) throw new Error(response.error.message);
  return response.result;
} };
const chain = { id: 44005, name: "QDay Aevum", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } } };
const client = viem.createPublicClient({ chain, transport: viem.custom(provider) });
const orderAbi = [{
  type: "function", name: "orders", stateMutability: "view", inputs: [{ name: "", type: "bytes32" }],
  outputs: [
    { name: "quoteId", type: "bytes32" }, { name: "payer", type: "address" }, { name: "providerBusinessId", type: "uint256" },
    { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" }, { name: "released", type: "uint256" },
    { name: "refunded", type: "uint256" }, { name: "deadline", type: "uint64" }, { name: "acceptanceEnd", type: "uint64" },
    { name: "inputHash", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }, { name: "deliveredAt", type: "uint64" },
    { name: "status", type: "uint8" }, { name: "milestoneAccepted", type: "bool" },
  ],
}, { type: "function", name: "totalEscrow", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] }];
const tokenAbi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "event", name: "Transfer", anonymous: false, inputs: [
    { name: "from", type: "address", indexed: true }, { name: "to", type: "address", indexed: true },
    { name: "value", type: "uint256", indexed: false },
  ] },
];
const txHash = evidence.transactionHash;
const [tx, receipt, headHex] = await Promise.all([
  client.getTransaction({ hash: txHash }),
  client.getTransactionReceipt({ hash: txHash }),
  client.getBlockNumber(),
]);
if (receipt.status !== "success" || tx.from.toLowerCase() !== customer || tx.to?.toLowerCase() !== kernel) {
  throw new Error("legacy refund transaction identity or status mismatch: " + JSON.stringify({ status: receipt.status, from: tx.from, to: tx.to, customer, kernel }));
}
const calldata = viem.decodeFunctionData({ abi: [{ type: "function", name: "claimExpired", stateMutability: "nonpayable",
  inputs: [{ name: "orderId", type: "bytes32" }], outputs: [] }], data: tx.input });
if (calldata.functionName !== "claimExpired" || calldata.args[0].toLowerCase() !== evidence.orderId.toLowerCase()) throw new Error("refund calldata does not claim the evidenced order");
if (Number(receipt.blockNumber) !== evidence.blockNumber || receipt.gasUsed.toString() !== evidence.gasUsed) throw new Error("refund receipt block or gas differs from evidence");
const block = await client.getBlock({ blockNumber: receipt.blockNumber });
if (block.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) throw new Error("refund receipt block is not canonical");
const refundEvent = kernelAbi.find((item) => item.type === "event" && item.name === "OrderRefunded");
const refundLogs = receipt.logs.filter((log) => log.address.toLowerCase() === kernel && log.topics[0]?.toLowerCase() === topic("OrderRefunded(bytes32,uint256)"));
if (refundLogs.length !== 1) throw new Error("receipt must contain exactly one V1 OrderRefunded event");
const event = viem.decodeEventLog({ abi: [refundEvent], data: refundLogs[0].data, topics: refundLogs[0].topics }).args;
if (event.orderId.toLowerCase() !== evidence.orderId.toLowerCase() || event.amount !== amount) throw new Error("OrderRefunded arguments do not match");
const transfers = receipt.logs.filter((log) => log.address.toLowerCase() === token && log.topics[0]?.toLowerCase() === topic("Transfer(address,address,uint256)"))
  .map((log) => viem.decodeEventLog({ abi: tokenAbi, eventName: "Transfer", data: log.data, topics: log.topics }).args);
const refundTransfers = transfers.filter((item) => item.from.toLowerCase() === kernel && item.to.toLowerCase() === customer && item.value === amount);
if (refundTransfers.length !== 1) throw new Error("receipt lacks the exact kernel-to-customer tUSD8 refund transfer");
const previous = receipt.blockNumber - 1n;
const balanceBefore = await client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [customer], blockNumber: previous });
const balanceAfter = await client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [customer], blockNumber: receipt.blockNumber });
if (balanceAfter - balanceBefore !== amount) throw new Error("customer token balance effect does not equal the refund amount");
const order = await client.readContract({ address: kernel, abi: orderAbi, functionName: "orders", args: [evidence.orderId] });
const totalEscrow = await client.readContract({ address: kernel, abi: orderAbi, functionName: "totalEscrow" });
if (Number(order[12]) !== 5 || order[6] !== amount || totalEscrow !== 0n) throw new Error("legacy order refund state or escrow does not reconcile");
const confirmations = Number(headHex - receipt.blockNumber + 1n);
if (confirmations < 2) throw new Error("refund receipt lacks two confirmations");
console.log(JSON.stringify({ verified: true, transactionHash: txHash, blockNumber: Number(receipt.blockNumber),
  confirmations, amountBaseUnits: amount.toString(), amountTUSD8: "0.010000", gasUsed: receipt.gasUsed.toString(),
  customerBalanceDeltaBaseUnits: (balanceAfter - balanceBefore).toString(), orderStatus: "Refunded", legacyEscrowBaseUnits: totalEscrow.toString() }, null, 2));
