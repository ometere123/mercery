import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
const viem = require("viem");
const { privateKeyToAccount } = require("viem/accounts");
const manifest = JSON.parse(await fs.readFile(new URL("../deployments/aevum-44005.json", import.meta.url), "utf8"));
const rpc = process.env.RPC_URL ?? manifest.rpcUrl;
const token = manifest.token.address.toLowerCase();
const tokenAbi = [
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
];
function rpcCall(method, params = []) {
  const raw = execFileSync("curl", ["-fsS", "--max-time", "35", "-H", "content-type: application/json",
    "-d", JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), rpc], { encoding: "utf8" });
  const result = JSON.parse(raw);
  if (result.error) throw new Error(result.error.message);
  return result.result;
}
function format(units, decimals) {
  const base = 10n ** BigInt(decimals);
  const whole = units / base;
  const fraction = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? whole + "." + fraction : whole.toString();
}
const chainId = Number(BigInt(rpcCall("eth_chainId", [])));
if (chainId !== 44005) throw new Error("RPC chain ID differs from Aevum");
const block = Number(BigInt(rpcCall("eth_blockNumber", [])));
const tokenDecimalsData = rpcCall("eth_call", [{ to: token, data: viem.encodeFunctionData({ abi: tokenAbi, functionName: "decimals" }) }, "latest"]);
const tokenDecimals = Number(viem.decodeFunctionResult({ abi: tokenAbi, functionName: "decimals", data: tokenDecimalsData }));
if (tokenDecimals !== 6) throw new Error("canonical token decimals differ from six");

const entries = [
  { label: "Deployer", address: manifest.deployer },
  ...manifest.businesses.map((business) => ({ label: "Business " + String.fromCharCode(64 + business.id) + " owner", address: business.owner })),
  ...manifest.contracts.EnterpriseVaults.map((vault) => ({ label: "Business " + String.fromCharCode(64 + vault.businessId) + " vault", address: vault.address })),
  { label: "Active kernel", address: manifest.contracts.CommerceKernel.address },
];
if (manifest.customer) entries.push({ label: "Customer", address: manifest.customer });
if (manifest.relayer) entries.push({ label: "Relayer", address: manifest.relayer });
if (!manifest.customer && manifest.verification?.clearing?.restrictedOrder?.payer) {
  entries.push({ label: "Customer", address: manifest.verification.clearing.restrictedOrder.payer });
}
const legacy = JSON.parse(await fs.readFile(new URL("../deployments/aevum-44005-legacy.json", import.meta.url), "utf8"));
if (legacy.contracts?.CommerceKernel?.address) entries.push({ label: "Superseded V1 kernel", address: legacy.contracts.CommerceKernel.address });
const relayerKey = process.env.RELAYER_PRIVATE_KEY;
if (relayerKey && /^(0x)?[0-9a-fA-F]{64}$/.test(relayerKey)) {
  const normalized = relayerKey.startsWith("0x") ? relayerKey : "0x" + relayerKey;
  entries.push({ label: "Existing relayer wallet", address: privateKeyToAccount(normalized).address });
}
const accounts = [];
for (const entry of entries) {
  const address = entry.address.toLowerCase();
  const native = BigInt(rpcCall("eth_getBalance", [address, "latest"]));
  const callData = viem.encodeFunctionData({ abi: tokenAbi, functionName: "balanceOf", args: [address] });
  const tokenData = rpcCall("eth_call", [{ to: token, data: callData }, "latest"]);
  const tokenUnits = BigInt(viem.decodeFunctionResult({ abi: tokenAbi, functionName: "balanceOf", data: tokenData }));
  accounts.push({ label: entry.label, address, nativeWei: native.toString(), nativeTQDAY: format(native, 18),
    tUSD8BaseUnits: tokenUnits.toString(), tUSD8: format(tokenUnits, tokenDecimals) });
}
const evidence = { checkedAt: new Date().toISOString(), chainId, observedBlock: block, rpc, token,
  tokenDecimals, gasToken: "tQDAY", gasTokenDecimals: 18, accounts };
const evidencePath = process.env.BALANCE_EVIDENCE_PATH ?? "../evidence/aevum-wallet-balances-2026-12-09.json";
await fs.writeFile(new URL(evidencePath, import.meta.url), JSON.stringify(evidence, null, 2) + "\n");
console.log(JSON.stringify(evidence, null, 2));
