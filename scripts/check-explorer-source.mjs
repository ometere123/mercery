import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const manifest = JSON.parse(await fs.readFile("deployments/aevum-44005.json", "utf8"));
const address = manifest.contracts.CommerceKernel.address;
const url = new URL("https://explorer-test.qday.info/api");
url.searchParams.set("module", "contract");
url.searchParams.set("action", "getsourcecode");
url.searchParams.set("address", address);
const responseText = execFileSync("curl", ["-fsS", "--max-time", "30", url.toString()], { encoding: "utf8", maxBuffer: 5 * 1024 * 1024 });
const response = JSON.parse(responseText);
const explorer = Array.isArray(response.result) ? response.result[0] : null;
if (response.status !== "1" || !explorer || explorer.ContractName !== "CommerceKernel") throw new Error("QDay explorer did not return verified CommerceKernel source");
const localSource = await fs.readFile("contracts/CommerceKernel.sol");
const explorerSource = Buffer.from(explorer.SourceCode ?? "");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const localSourceSha256 = sha(localSource);
if (!explorerSource.equals(localSource)) throw new Error("QDay explorer source differs byte-for-byte from contracts/CommerceKernel.sol");
if (explorer.CompilerVersion !== "v0.8.24+commit.e11b9ed9" || explorer.EVMVersion !== "shanghai" || explorer.OptimizationUsed !== "true" || Number(explorer.OptimizationRuns) !== 200) {
  throw new Error("QDay explorer compiler settings differ from the reproducible manifest");
}
const constructorArguments = "0x" + Buffer.from(manifest.token.address.slice(2).toLowerCase().padStart(64, "0"), "hex").toString("hex");
if (explorer.ConstructorArguments?.toLowerCase() !== constructorArguments.toLowerCase()) throw new Error("QDay explorer constructor arguments differ from the manifest");
if (localSourceSha256 !== manifest.contracts.CommerceKernel.sourceSha256) throw new Error("Local source hash differs from the deployed manifest");
const evidence = {
  checkedAt: new Date().toISOString(),
  explorer: "https://explorer-test.qday.info",
  chainId: manifest.chainId,
  contractAddress: address,
  status: "Pass - Verified",
  verificationGuid: manifest.sourceVerification.guid,
  contractName: explorer.ContractName,
  compilerVersion: explorer.CompilerVersion,
  evmVersion: explorer.EVMVersion,
  optimizerEnabled: explorer.OptimizationUsed === "true",
  optimizerRuns: Number(explorer.OptimizationRuns),
  constructorArguments: explorer.ConstructorArguments,
  sourceSha256: localSourceSha256,
  sourceMatchesByteForByte: true,
};
await fs.writeFile("evidence/aevum-v4-source-verification.json", `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence));
