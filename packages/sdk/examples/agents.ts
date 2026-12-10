// Two independent processes can exchange the non-secret journal and CSV input.
// MERCERY_SIGNER_KEY is provided separately to each role.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { createPublicClient, createWalletClient, getAddress, http, keccak256, parseAbi, parseEventLogs, stringToHex, type Address, type Hash, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { Mercery, chain, kernelAbi, tokenAbi } from "../src/index.ts";

type Journal = {
  purchaseId: Hash; buyer: Address; supplier: Address; buyerId: string; supplierId: string;
  service: string; inputHash: Hash; amount: string; acceptBy: string; deliveryDeadline: string;
  dueDate: string; acceptanceWindow: string; receipts: Record<string, Hash>;
  jobId?: string; outputDigest?: string;
};
const [stage, file, inputFile] = process.argv.slice(2);
assert(file && inputFile && ["commit", "deliver", "accept"].includes(stage), "Usage: agents.ts commit|deliver|accept JOURNAL INPUT.csv");
assert.equal(process.env.MERCERY_SDK_EXECUTE, "1");
const key = process.env.MERCERY_SIGNER_KEY as Hex | undefined;
assert(key && /^0x[0-9a-f]{64}$/i.test(key), "Provide this agent's signer through MERCERY_SIGNER_KEY");
const account = privateKeyToAccount(key);
const rpcUrl = process.env.MERCERY_RPC_URL ?? chain.rpcUrls.default.http[0];
const rpc = createPublicClient({ chain, transport: http(rpcUrl) });
const wallet = createWalletClient({ account, chain, transport: http(rpcUrl) });
const sdk = new Mercery({
  apiUrl: process.env.MERCERY_API_URL ?? "https://mercery-api.delealufejoel.workers.dev",
  publicClient: rpc,
  signer: {
    address: account.address,
    signMessage: message => account.signMessage({ message }),
    sendTransaction: async tx => {
      const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data });
      console.log(JSON.stringify({ stage, submitted: hash }));
      return hash;
    },
  },
});
const input = fs.readFileSync(inputFile, "utf8");
const inputHash = keccak256(stringToHex(input));
const serviceHash = (name: string) => keccak256(stringToHex(name));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
let state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) as Journal : undefined;
const save = () => {
  const temp = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(temp, file);
};
const ownerBusiness = (owner: Address) => rpc.readContract({ address: sdk.kernel, abi: kernelAbi, functionName: "businessOfOwner", args: [owner] });
const cash = (vault: Address, blockNumber: bigint) => rpc.readContract({ address: sdk.token, abi: tokenAbi, functionName: "balanceOf", args: [vault], blockNumber });

await sdk.verifyNetwork();
if (!state && stage === "commit") {
  const supplier = getAddress(process.env.MERCERY_SUPPLIER ?? "");
  assert(!same(supplier, account.address));
  const maximum = BigInt(process.env.MERCERY_BUYER_MAX_UNITS ?? "0");
  const amount = BigInt(process.env.MERCERY_AGREED_UNITS ?? "0");
  assert(amount > 0n && amount <= maximum, "Agreed amount exceeds the buyer policy");
  const [buyerId, supplierId] = await Promise.all([ownerBusiness(account.address), ownerBusiness(supplier)]);
  assert(buyerId && supplierId && buyerId !== supplierId, "Both agents must own independent enterprises");
  const { services } = await sdk.services();
  const service = services.find(entry => entry.id === process.env.MERCERY_SERVICE && BigInt(entry.businessId) === supplierId);
  assert(service, "The selected supplier and service must appear in the Worker catalog");
  const block = await rpc.getBlock();
  state = { purchaseId: keccak256(stringToHex(randomUUID())), buyer: account.address, supplier, buyerId: String(buyerId),
    supplierId: String(supplierId), service: service.id, inputHash, amount: String(amount), acceptBy: String(block.timestamp + 3600n),
    deliveryDeadline: String(block.timestamp + 7200n), dueDate: String(block.timestamp + 14400n), acceptanceWindow: "3600", receipts: {} };
  save();
}
assert(state && state.inputHash === inputHash);
const { purchaseId, buyer, supplier, service } = state;
const amount = BigInt(state.amount);
const buyerId = BigInt(state.buyerId);
const supplierId = BigInt(state.supplierId);
assert(same(account.address, stage === "deliver" ? supplier : buyer), "Wrong wallet for this stage");
const [buyerEnterprise, supplierEnterprise] = await Promise.all([sdk.enterprise(buyerId), sdk.enterprise(supplierId)]);
assert(same(buyerEnterprise[0], buyer) && same(supplierEnterprise[0], supplier), "Registered owners differ from the journal");

let purchase = await sdk.purchase(purchaseId);
if (stage === "commit" && purchase[16] === 0) {
  assert(amount <= BigInt(process.env.MERCERY_BUYER_MAX_UNITS ?? "0"));
  const receipt = await sdk.execute("commitPurchaseV2", [purchaseId, buyerId, supplierId, amount, BigInt(state.acceptBy),
    BigInt(state.deliveryDeadline), BigInt(state.acceptanceWindow), BigInt(state.dueDate), serviceHash(service), inputHash, true]);
  state.receipts.commit = receipt.transactionHash;
  save();
  purchase = await sdk.purchase(purchaseId);
}
assert.equal(purchase[0], buyerId);
assert.equal(purchase[1], supplierId);
assert.equal(purchase[2], amount);
assert.equal(purchase[8], serviceHash(service));
assert.equal(purchase[9], inputHash);
assert.equal(purchase[13], true);

if (stage === "deliver") {
  assert(amount >= BigInt(process.env.MERCERY_SUPPLIER_MIN_UNITS ?? "0"), "Price falls below the supplier policy");
  if (purchase[16] === 1) {
    state.receipts.supplierAccept = (await sdk.execute("acceptPurchase", [purchaseId])).transactionHash;
    save();
  }
  await sdk.authenticate();
  const key = `sdk-supplier-${purchaseId.slice(2)}`;
  let job = await sdk.executeSupplierWork(purchaseId, { input, inputType: "csv" }, key);
  for (let attempt = 0; job.state !== "completed" && attempt < 16; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    job = await sdk.recoverPurchase(purchaseId);
  }
  assert.equal(job.state, "completed");
  state.jobId = String(job.jobId);
  state.outputDigest = String(job.outputDigest);
  state.receipts.delivery = (job.delivery as { transactionHash: Hash }).transactionHash;
  save();
  await sdk.revokeSession();
}

if (stage === "accept") {
  assert(amount <= BigInt(process.env.MERCERY_BUYER_MAX_UNITS ?? "0"));
  assert(state.jobId && state.outputDigest && state.receipts.delivery);
  await sdk.authenticate();
  const job = await sdk.recoverPurchase(purchaseId);
  const artifacts = job.artifacts as { id: string; digest: string }[];
  const result = artifacts.find(artifact => artifact.id.endsWith(":result"));
  assert(result);
  const body = await sdk.verifyArtifact(result.id, result.digest);
  const artifact = JSON.parse(body);
  assert.equal(artifact.inputDigest, createHash("sha256").update(input).digest("hex"));
  assert.equal(artifact.outputDigest, state.outputDigest);
  assert.equal(purchase[10], `0x${state.outputDigest}`);
  if (purchase[16] === 3) {
    state.receipts.payment = (await sdk.execute("acceptDeliveredPurchase", [purchaseId])).transactionHash;
    save();
  }
  assert.equal((await sdk.purchase(purchaseId))[16], 5);
  assert(state.receipts.payment, "Recover the original payment receipt before verifying cash movement");
  const receipt = await sdk.confirm(state.receipts.payment);
  const transferAbi = parseAbi(["event Transfer(address indexed from,address indexed to,uint256 value)"]);
  const transfers = parseEventLogs({ abi: transferAbi, logs: receipt.logs.filter(log => same(log.address, sdk.token)) });
  assert(transfers.some(log => same(log.args.from, buyerEnterprise[1]) && same(log.args.to, supplierEnterprise[1]) && log.args.value === amount));
  const before = receipt.blockNumber - 1n;
  assert.equal(await cash(buyerEnterprise[1], before) - await cash(buyerEnterprise[1], receipt.blockNumber), amount);
  assert.equal(await cash(supplierEnterprise[1], receipt.blockNumber) - await cash(supplierEnterprise[1], before), amount);
  await sdk.revokeSession();
}
console.log(JSON.stringify({ stage, purchaseId, status: (await sdk.purchase(purchaseId))[16], amount: state.amount, receipts: state.receipts }));
