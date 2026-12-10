import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const { createPublicClient, createWalletClient, custom, defineChain } = require("viem");
const { privateKeyToAccount } = require("viem/accounts");

const rpcUrl = process.env.AEVUM_RPC_URL ?? "https://rpc-test.qday.info";
const tokenAddress = (process.env.TOKEN_ADDRESS ?? "0x456569838f1d43009A91ebA4263147Afd7233483").toLowerCase();
const oldManifestPath = process.env.OLD_V3_MANIFEST ?? "deployments/aevum-44005-v3-superseded.json";
const activeManifestPath = process.env.ACTIVE_MANIFEST ?? "deployments/aevum-44005.json";
const evidencePath = process.env.MIGRATION_EVIDENCE_OUT ?? "evidence/v3-v4-treasury-migration.json";

const oldManifest = JSON.parse(await fs.readFile(oldManifestPath, "utf8"));
const activeManifest = JSON.parse(await fs.readFile(activeManifestPath, "utf8"));
const kernelArtifact = JSON.parse(await fs.readFile(new URL("../artifacts/forge/CommerceKernel.sol/CommerceKernel.json", import.meta.url), "utf8"));
const vaultArtifact = JSON.parse(await fs.readFile(new URL("../artifacts/forge/CommerceKernel.sol/EnterpriseVault.json", import.meta.url), "utf8"));
const erc20Abi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
];

function rpc(method, params = []) {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  const delays = [0, 250, 800, 1600];
  let lastError;
  for (const delay of delays) {
    if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    try {
      const raw = execFileSync("curl", ["-sS", "--max-time", "25", "-X", "POST", "-H", "content-type: application/json", "--data-binary", payload, rpcUrl], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      const body = JSON.parse(raw);
      if (body.error) throw new Error(`RPC ${method}: ${body.error.message}`);
      if (!Object.hasOwn(body, "result")) throw new Error(`RPC ${method} omitted result`);
      return body.result;
    } catch (error) { lastError = error; }
  }
  throw lastError ?? new Error(`RPC ${method} failed`);
}

const transport = custom({ request: ({ method, params }) => rpc(method, params ?? []) });
const chain = defineChain({
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } },
  blockExplorers: { default: { name: "Aevum Explorer", url: "https://explorer-test.qday.info" } },
});
const publicClient = createPublicClient({ chain, transport });
const oldKernel = oldManifest.contracts.CommerceKernel.address;
const newKernel = activeManifest.contracts.CommerceKernel.address;
const oldVaults = new Map(oldManifest.contracts.EnterpriseVaults.map((item) => [Number(item.businessId), item.address]));
const newVaults = new Map(activeManifest.contracts.EnterpriseVaults.map((item) => [Number(item.businessId), item.address]));
const walletFile = process.env.MERCERY_WALLETS_FILE;
const walletRecords = walletFile ? JSON.parse(await fs.readFile(walletFile, "utf8")).data : [];
const privateKeyEnvByBusiness = { 1: "BUSINESS_A_PRIVATE_KEY", 2: "BUSINESS_B_PRIVATE_KEY", 3: "BUSINESS_C_PRIVATE_KEY" };
const results = [];

if (Number(await publicClient.getChainId()) !== 44005) throw new Error("Connected RPC is not Aevum chain 44005");
if (tokenAddress !== "0x456569838f1d43009a91eba4263147afd7233483") throw new Error("Unexpected settlement token");
if ((await publicClient.readContract({ address: oldKernel, abi: kernelArtifact.abi, functionName: "totalEscrow" })) !== 0n) {
  throw new Error("V3 still has restricted customer escrow; migration is blocked");
}
if ((await publicClient.readContract({ address: tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [oldKernel] })) !== 0n) {
  throw new Error("V3 kernel contains token balance outside enumerated escrow; migration is blocked");
}

for (const business of oldManifest.businesses) {
  const businessId = Number(business.id);
  const oldVault = oldVaults.get(businessId);
  const newVault = newVaults.get(businessId);
  if (!oldVault || !newVault) throw new Error(`Business ${businessId} has no old/new vault mapping`);
  const expected = BigInt(oldManifest.verification.currentVaultBalances.find((item) => Number(item.businessId) === businessId)?.units ?? -1);
  if (expected < 0n) throw new Error(`Business ${businessId} lacks an independently observed legacy balance`);
  const [oldBalance, oldFree, exposure, oldReserve, newBalance, ownerBalance] = await Promise.all([
    publicClient.readContract({ address: tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [oldVault] }),
    publicClient.readContract({ address: oldKernel, abi: kernelArtifact.abi, functionName: "freeCash", args: [BigInt(businessId)] }),
    publicClient.readContract({ address: oldKernel, abi: kernelArtifact.abi, functionName: "businessExposure", args: [BigInt(businessId)] }),
    publicClient.readContract({ address: oldKernel, abi: kernelArtifact.abi, functionName: "reservedImmediate", args: [BigInt(businessId)] }),
    publicClient.readContract({ address: tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [newVault] }),
    publicClient.readContract({ address: tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [business.owner] }),
  ]);
  const pendingExposure = BigInt(exposure[0]);
  const openExposure = BigInt(exposure[1]);
  if (pendingExposure !== 0n || openExposure !== 0n || oldReserve !== 0n) throw new Error(`Business ${businessId} has outstanding V3 financial exposure`);
  if (oldBalance !== oldFree) throw new Error(`Business ${businessId} vault contains restricted or unaccounted tokens`);
  if (oldBalance + newBalance !== expected) throw new Error(`Business ${businessId} old/new balances differ from the documented V3 snapshot`);
  if (oldBalance === 0n && newBalance === expected) {
    results.push({ businessId, owner: business.owner, oldVault, newVault, amountUnits: expected.toString(), alreadyMigrated: true, transactions: [] });
    continue;
  }
  if (oldBalance !== expected || newBalance !== 0n) throw new Error(`Business ${businessId} migration state is partial or unexpected; refusing to move funds`);

  const privateKey = process.env[privateKeyEnvByBusiness[businessId]]
    ?? walletRecords.find((record) => record.address.toLowerCase() === business.owner.toLowerCase())?.private_key;
  if (!privateKey) throw new Error(`Missing scoped owner signer for business ${businessId}`);
  const account = privateKeyToAccount(privateKey);
  if (account.address.toLowerCase() !== business.owner.toLowerCase()) throw new Error(`Signer does not match business ${businessId} owner`);
  const walletClient = createWalletClient({ account, chain, transport });
  const transactions = [];

  const withdrawHash = await walletClient.writeContract({ address: oldVault, abi: vaultArtifact.abi, functionName: "withdrawFree", args: [account.address, oldBalance] });
  const withdrawReceipt = await publicClient.waitForTransactionReceipt({ hash: withdrawHash, confirmations: 2 });
  if (withdrawReceipt.status !== "success") throw new Error(`Business ${businessId} V3 withdrawal failed`);
  transactions.push({ action: "withdrawFree", hash: withdrawHash, blockNumber: Number(withdrawReceipt.blockNumber), gasUsed: withdrawReceipt.gasUsed.toString() });

  const allowance = await publicClient.readContract({ address: tokenAddress, abi: erc20Abi, functionName: "allowance", args: [account.address, newVault] });
  if (allowance !== oldBalance) {
    if (allowance !== 0n) {
      const resetHash = await walletClient.writeContract({ address: tokenAddress, abi: erc20Abi, functionName: "approve", args: [newVault, 0n] });
      const resetReceipt = await publicClient.waitForTransactionReceipt({ hash: resetHash, confirmations: 2 });
      if (resetReceipt.status !== "success") throw new Error(`Business ${businessId} allowance reset failed`);
      transactions.push({ action: "resetAllowance", hash: resetHash, blockNumber: Number(resetReceipt.blockNumber), gasUsed: resetReceipt.gasUsed.toString() });
    }
    const approveHash = await walletClient.writeContract({ address: tokenAddress, abi: erc20Abi, functionName: "approve", args: [newVault, oldBalance] });
    const approveReceipt = await publicClient.waitForTransactionReceipt({ hash: approveHash, confirmations: 2 });
    if (approveReceipt.status !== "success") throw new Error(`Business ${businessId} exact allowance failed`);
    transactions.push({ action: "approveExact", hash: approveHash, amountUnits: oldBalance.toString(), blockNumber: Number(approveReceipt.blockNumber), gasUsed: approveReceipt.gasUsed.toString() });
  }

  const depositHash = await walletClient.writeContract({ address: newVault, abi: vaultArtifact.abi, functionName: "deposit", args: [oldBalance] });
  const depositReceipt = await publicClient.waitForTransactionReceipt({ hash: depositHash, confirmations: 2 });
  if (depositReceipt.status !== "success") throw new Error(`Business ${businessId} V4 deposit failed`);
  transactions.push({ action: "deposit", hash: depositHash, amountUnits: oldBalance.toString(), blockNumber: Number(depositReceipt.blockNumber), gasUsed: depositReceipt.gasUsed.toString() });

  const [oldAfter, newAfter, ownerAfter, freeAfter] = await Promise.all([
    publicClient.readContract({ address: tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [oldVault] }),
    publicClient.readContract({ address: tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [newVault] }),
    publicClient.readContract({ address: tokenAddress, abi: erc20Abi, functionName: "balanceOf", args: [business.owner] }),
    publicClient.readContract({ address: newKernel, abi: kernelArtifact.abi, functionName: "freeCash", args: [BigInt(businessId)] }),
  ]);
  if (oldAfter !== 0n || newAfter !== expected || freeAfter !== expected || ownerAfter !== ownerBalance) {
    throw new Error(`Business ${businessId} post-migration token conservation check failed`);
  }
  results.push({ businessId, owner: business.owner, oldVault, newVault, amountUnits: expected.toString(), oldVaultBalanceAfter: oldAfter.toString(), newVaultBalanceAfter: newAfter.toString(), ownerBalanceUnchanged: true, alreadyMigrated: false, transactions });
}

const evidence = {
  checkedAt: new Date().toISOString(),
  chainId: 44005,
  token: tokenAddress,
  fromKernel: oldKernel,
  toKernel: newKernel,
  restrictedEscrowUnitsBeforeMigration: "0",
  businessTreasuries: results,
  totalUnitsMoved: results.reduce((sum, item) => sum + BigInt(item.amountUnits), 0n).toString(),
  conservation: results.every((item) => item.oldVaultBalanceAfter === "0" || item.alreadyMigrated)
    && results.every((item) => item.newVaultBalanceAfter === item.amountUnits || item.alreadyMigrated),
};
if (!evidence.conservation) throw new Error("Treasury migration evidence failed its conservation assertion");
await fs.writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o644 });
console.log(JSON.stringify(evidence));
