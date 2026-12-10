import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { buildSync } = createRequire(require.resolve("wrangler/package.json"))("esbuild");
const bundle = buildSync({
  entryPoints: [new URL("../src/mcp.ts", import.meta.url).pathname],
  bundle: true, platform: "node", format: "esm", write: false
}).outputFiles[0].text;
const { handleMcp } = await import("data:text/javascript;base64," + Buffer.from(bundle).toString("base64"));
const env = {
  CHAIN_ID: "44005", RPC_URL: "https://rpc-test.qday.info", TOKEN_ADDRESS: "0x456569838f1d43009A91ebA4263147Afd7233483",
  KERNEL_ADDRESS: "0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2", DEPLOY_BLOCK: "5322020",
  EXPLORER_URL: "https://explorer-test.qday.info", CONFIRMATIONS: "2"
};
const rpc = async (method, params) => {
  if (method === "eth_getTransactionReceipt") return { status: "0x1", blockHash: "0x" + "11".repeat(32), transactionHash: params[0] };
  if (method === "eth_getBlockByHash") return { hash: params[0], number: "0x1" };
  throw new Error(`unexpected ${method}`);
};
async function call(method, params = {}, headers = {}) {
  const request = new Request("https://mercery.example/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const response = await handleMcp(request, env, rpc);
  return { status: response.status, body: await response.json() };
}

test("remote MCP negotiates, advertises stable tools, and serves public deterministic evidence", async () => {
  const initialized = await call("initialize", { protocolVersion: "2025-11-25" });
  assert.equal(initialized.status, 200);
  assert.equal(initialized.body.result.serverInfo.name, "mercery-remote");
  const listed = await call("tools/list");
  assert.ok(listed.body.result.tools.some(item => item.name === "mercery_verify_transaction"));
  const clearing = await call("tools/call", { name: "mercery_clearing_preview", arguments: {
    obligations: [
      { debtor: "0x1111111111111111111111111111111111111111", creditor: "0x2222222222222222222222222222222222222222", amount: "100" },
      { debtor: "0x2222222222222222222222222222222222222222", creditor: "0x3333333333333333333333333333333333333333", amount: "100" }
    ]
  } });
  const text = clearing.body.result.content[0].text;
  assert.deepEqual(JSON.parse(text), { gross: "200", residual: "100", transferVolumeReduction: "100", transfers: [
    { from: "0x1111111111111111111111111111111111111111", to: "0x3333333333333333333333333333333333333333", amount: "100" }
  ] });
  const artifact = await call("tools/call", { name: "mercery_verify_artifact", arguments: { content: "ledger", digest: "0".repeat(64), sizeBytes: 6 } });
  assert.equal(JSON.parse(artifact.body.result.content[0].text).verified, false);
  const tx = "0x" + "22".repeat(32);
  const verified = await call("tools/call", { name: "mercery_verify_transaction", arguments: { txHash: tx } });
  assert.equal(JSON.parse(verified.body.result.content[0].text).verified, true);
});

test("remote MCP keeps private reads authenticated and rejects non-POST transport", async () => {
  const unauthenticated = await call("tools/call", { name: "mercery_financial_report", arguments: { businessId: 1 } });
  assert.equal(unauthenticated.status, 401);
  const get = await handleMcp(new Request("https://mercery.example/mcp", { method: "GET" }), env, rpc);
  assert.equal(get.status, 405);
});
