import fs from "node:fs/promises";
import { createHash } from "node:crypto";

const root = "deployments/abis";
await fs.mkdir(root, { recursive: true });
const specs = [
  ["CommerceKernel", "CommerceKernel-v4.json", "artifacts/forge/CommerceKernel.sol/CommerceKernel.json"],
  ["EnterpriseVault", "EnterpriseVault-v4.json", "artifacts/forge/CommerceKernel.sol/EnterpriseVault.json"],
];
const outputs = [];
for (const [contract, filename, artifactPath] of specs) {
  const artifact = JSON.parse(await fs.readFile(artifactPath, "utf8"));
  const bytes = Buffer.from(`${JSON.stringify(artifact.abi, null, 2)}\n`);
  await fs.writeFile(`${root}/${filename}`, bytes);
  outputs.push({ contract, path: `${root}/${filename}`, sha256: createHash("sha256").update(bytes).digest("hex"), entries: artifact.abi.length });
}
const manifestPath = "deployments/aevum-44005.json";
const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
const [kernel, vault] = outputs;
manifest.contracts.CommerceKernel.abiPath = kernel.path;
manifest.contracts.CommerceKernel.abiSha256 = kernel.sha256;
for (const entry of manifest.contracts.EnterpriseVaults) {
  entry.abiPath = vault.path;
  entry.abiSha256 = vault.sha256;
}
manifest.contracts.abiExportedAt = new Date().toISOString();
manifest.contracts.abiCompilerArtifact = "artifacts/forge/CommerceKernel.sol/CommerceKernel.json";
await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
await fs.writeFile(`${root}/manifest.json`, `${JSON.stringify({ chainId: manifest.chainId, releaseVersion: manifest.releaseVersion, kernelAddress: manifest.contracts.CommerceKernel.address, exportedAt: manifest.contracts.abiExportedAt, contracts: outputs }, null, 2)}\n`);
console.log(JSON.stringify(outputs));
