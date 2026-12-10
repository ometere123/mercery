import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const { createPublicClient, createWalletClient, defineChain, http, parseAbi, parseEventLogs, keccak256, toHex } = require("viem");
const { privateKeyToAccount } = require("viem/accounts");

const manifest = JSON.parse(fs.readFileSync("deployments/aevum-44005.json"));
const kernel = manifest.contracts.CommerceKernel.address;
const token = manifest.token.address;
const abi = JSON.parse(fs.readFileSync("deployments/abis/CommerceKernel-v4.json"));
const tokenAbi = parseAbi(["function approve(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)", "event Transfer(address indexed from,address indexed to,uint256 value)"]);
const rpc = "https://rpc-test.qday.info";
const chain = defineChain({ id: 44005, name: "QDay Aevum", nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const client = createPublicClient({ chain, transport: http(rpc) });
const [mode, path] = process.argv.slice(2);
assert(["prepare", "refund", "verify"].includes(mode) && path, "Use prepare, refund or verify with a local fixture state path");
const payer = mode === "verify" ? null : privateKeyToAccount(process.env.REFUND_PAYER_KEY);
const provider = mode === "prepare" ? privateKeyToAccount(process.env.REFUND_PROVIDER_KEY) : null;
assert.equal(await client.getChainId(), 44005);
const read = (functionName, args = [], blockNumber) => client.readContract({ address: kernel, abi, functionName, args, blockNumber });
const balance = (account, blockNumber) => client.readContract({ address: token, abi: tokenAbi, functionName: "balanceOf", args: [account], blockNumber });
const business = await read("businesses", [1n]);
if (provider) assert.equal(business[0].toLowerCase(), provider.address.toLowerCase());
const send = async (account, functionName, args, address = kernel, contractAbi = abi) => {
  const { request } = await client.simulateContract({ account, address, abi: contractAbi, functionName, args });
  const hash = await createWalletClient({ account, chain, transport: http(rpc) }).writeContract(request);
  console.log(functionName, hash);
  const receipt = await client.waitForTransactionReceipt({ hash, confirmations: 2 });
  assert.equal(receipt.status, "success");
  assert.equal((await client.getBlock({ blockNumber: receipt.blockNumber })).hash, receipt.blockHash);
  return receipt;
};
const digest = text => keccak256(toHex(text));
const save = data => fs.writeFileSync(path, JSON.stringify(data, (_, value) => typeof value === "bigint" ? value.toString() : value, 2) + "\n", { mode: 0o600 });

if (mode === "prepare") {
  assert(!fs.existsSync(path), "Use a new state path for each run");
  assert(await balance(payer.address) >= 20000n, "Payer requires 20,000 base units");
  const state = { chainId: 44005, kernel, payer: payer.address, scope: "direct testnet contract refund fixtures", orders: [] };
  save(state);
  const allowance = await send(payer, "approve", [kernel, 20000n], token, tokenAbi);
  state.approval = allowance.transactionHash;
  for (const milestone of [0n, 2000n]) {
    const deadline = (await client.getBlock()).timestamp + (milestone ? 600n : 120n);
    const orderId = digest(crypto.randomUUID());
    const quote = await send(provider, "createQuote", [1n, payer.address, digest("operating-report"), digest("Refund acceptance fixture"), 10000n, milestone, deadline, deadline + 120n, digest(crypto.randomUUID())]);
    const [{ args: { quoteId } }] = parseEventLogs({ abi, eventName: "QuoteCreated", logs: quote.logs });
    const row = { orderId, quoteId, deadline, milestone, quote: quote.transactionHash, expectedRefund: 10000n - milestone };
    state.orders.push(row);
    save(state);
    const funding = await send(payer, "fundOrder", [quoteId, orderId]);
    row.funding = funding.transactionHash;
    save(state);
    if (milestone) {
      const delivery = await send(provider, "submitDelivery", [orderId, digest("Refund acceptance fixture milestone")]);
      const release = await send(payer, "acceptMilestone", [orderId]);
      const transfers = parseEventLogs({ abi: tokenAbi, eventName: "Transfer", logs: release.logs.filter(log => log.address.toLowerCase() === token.toLowerCase()) });
      assert(transfers.some(event => event.args.value === milestone && event.args.to.toLowerCase() === business[1].toLowerCase()));
      row.delivery = delivery.transactionHash;
      row.release = release.transactionHash;
      row.milestoneRecipient = business[1];
      save(state);
    }
  }
} else {
  const state = JSON.parse(fs.readFileSync(path));
  assert.equal(state.kernel, kernel);
  if (payer) assert.equal(state.payer, payer.address);
  if (mode === "verify") assert.equal(state.orders.length, 2);
  for (const row of state.orders) {
    if (mode === "refund" && (!row.funding || row.refund)) continue;
    if (mode === "verify") assert(row.refund?.hash, "Missing refund evidence");
    if (mode === "refund") {
      const order = await read("orders", [row.orderId]);
      const expiry = BigInt(Number(order[13]) === 1 ? order[8] : order[9]);
      const block = await client.getBlock();
      if (block.timestamp < expiry) {
        console.log(`Refund eligible at chain timestamp ${expiry} for ${row.orderId}`);
        continue;
      }
    }
    const receipt = mode === "verify"
      ? await client.getTransactionReceipt({ hash: row.refund.hash })
      : await send(payer, "claimExpired", [row.orderId]);
    assert.equal(receipt.status, "success");
    assert.equal(receipt.to.toLowerCase(), kernel.toLowerCase());
    assert.equal(receipt.from.toLowerCase(), state.payer.toLowerCase());
    assert.equal((await client.getBlock({ blockNumber: receipt.blockNumber })).hash, receipt.blockHash);
    if (mode === "verify") {
      assert.equal(receipt.blockHash, row.refund.blockHash);
      assert.equal(receipt.blockNumber, BigInt(row.refund.blockNumber));
    }
    const amount = BigInt(row.expectedRefund);
    const events = parseEventLogs({ abi, eventName: "OrderRefunded", logs: receipt.logs.filter(log => log.address.toLowerCase() === kernel.toLowerCase()) });
    assert(events.some(event => event.args.orderId === row.orderId && event.args.amount === amount));
    const transfers = parseEventLogs({ abi: tokenAbi, eventName: "Transfer", logs: receipt.logs.filter(log => log.address.toLowerCase() === token.toLowerCase()) });
    assert(transfers.some(event => event.args.from.toLowerCase() === kernel.toLowerCase() && event.args.to.toLowerCase() === state.payer.toLowerCase() && event.args.value === amount));
    const before = receipt.blockNumber - 1n;
    const after = receipt.blockNumber;
    assert.equal(await balance(state.payer, after) - await balance(state.payer, before), amount);
    assert.equal(await read("totalEscrow", [], before) - await read("totalEscrow", [], after), amount);
    const order = await read("orders", [row.orderId], after);
    assert.equal(Number(order[13]), 5);
    assert.equal(order[6], BigInt(row.milestone));
    assert.equal(order[7], amount);
    if (row.release) {
      const release = await client.getTransactionReceipt({ hash: row.release });
      assert.equal(release.status, "success");
      assert.equal((await client.getBlock({ blockNumber: release.blockNumber })).hash, release.blockHash);
      const paid = parseEventLogs({ abi: tokenAbi, eventName: "Transfer", logs: release.logs.filter(log => log.address.toLowerCase() === token.toLowerCase()) });
      assert(paid.some(event => event.args.from.toLowerCase() === kernel.toLowerCase() &&
        event.args.to.toLowerCase() === row.milestoneRecipient.toLowerCase() && event.args.value === BigInt(row.milestone)));
      assert.equal(order[5].toLowerCase(), row.milestoneRecipient.toLowerCase());
    }
    row.refund = { hash: receipt.transactionHash, blockNumber: after, blockHash: receipt.blockHash, amount, gasUsed: receipt.gasUsed };
    if (mode === "refund") save(state);
  }
}

console.log(JSON.stringify({ mode, evidencePath: path }));
