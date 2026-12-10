import fs from "node:fs/promises";

const templatePath = "docs/compiler-input-aevum-44005-v3.json";
const outputPath = "docs/compiler-input-aevum-44005.json";
const template = JSON.parse(await fs.readFile(templatePath, "utf8"));
const generatedHelper = "foundry-pp/DeployHelper734301ee142b241673fc88705bf7b24c46e05b684984d842604bc295d402b349.sol";
const files = [
  "contracts/CommerceKernel.sol",
  generatedHelper,
  "script/ConfigureRelease.s.sol",
  "script/ConfigureReleaseV4.s.sol",
  "script/Deploy.s.sol",
  "test/AevumTokenFork.t.sol",
  "test/ClearingAdversarial.t.sol",
  "test/CommerceKernel.t.sol",
  "test/ReleaseGateGaps.t.sol",
].sort();
const sources = {};
for (const path of files) {
  sources[path] = path === generatedHelper
    ? template.sources[path]
    : { content: await fs.readFile(path, "utf8") };
}
const input = { language: "Solidity", sources, settings: template.settings };
await fs.writeFile(outputPath, `${JSON.stringify(input, null, 2)}\n`);
console.log(JSON.stringify({ outputPath, sourceFiles: files, compilerSettings: {
  optimizer: input.settings.optimizer,
  viaIR: input.settings.viaIR,
  evmVersion: input.settings.evmVersion,
  bytecodeHash: input.settings.metadata.bytecodeHash,
} }));
