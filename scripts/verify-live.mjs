import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";

const manifest = JSON.parse(await fs.readFile(new URL("../deployments/aevum-44005.json", import.meta.url)));
const rpc = manifest.rpcUrl;
const call = async (method, params = []) => {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  try {
    return await (await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: payload })).json();
  } catch {
    return JSON.parse(execFileSync("curl", ["-sS", "-X", "POST", "-H", "content-type: application/json", "--data-binary", payload, rpc], { encoding: "utf8" }));
  }
};
const chainId = Number.parseInt((await call("eth_chainId")).result, 16);
if (chainId !== manifest.chainId) throw new Error(`wrong chain ${chainId}`);
const code = (await call("eth_getCode", [manifest.contracts.CommerceKernel.address, "latest"])).result;
if (!code || code === "0x") throw new Error("kernel has no runtime code");
const balanceOf = (address) => `0x70a08231000000000000000000000000${address.slice(2).toLowerCase()}`;
const balances = await Promise.all(manifest.contracts.EnterpriseVaults.map(async vault => ({ businessId: vault.businessId, vault: vault.address, raw: BigInt((await call("eth_call", [{ to: manifest.token.address, data: balanceOf(vault.address) }, "latest"])).result) }))); 
console.log(JSON.stringify({ chainId, kernel: manifest.contracts.CommerceKernel.address, runtimeBytes: (code.length - 2) / 2, balances: balances.map(x => ({ ...x, raw: x.raw.toString() })) }, null, 2));

