import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { encodeFunctionData, hashTypedData, keccak256, stringToHex } from "viem";
import { Mercery, MerceryError, addresses } from "./index.ts";

const account = privateKeyToAccount("0x" + "25".repeat(32));
const challengeId = "sdk-fixture";
function setup(handler, client = {}) {
  const requests = [];
  let signed = 0;
  let sent = 0;
  const sdk = new Mercery({
    apiUrl: "https://worker.example",
    publicClient: client,
    signer: { address: account.address, async signMessage(message) { signed++; return account.signMessage({ message }); },
      async sendTransaction() { sent++; throw new Error("Unexpected broadcast"); } },
    fetch: async (url, options) => {
      requests.push({ url, options });
      const pathname = url.pathname;
      if (pathname === "/v1/auth/challenge") {
        const good = `MERCERY login\nAddress: ${account.address.toLowerCase()}\nChain: 44005\nChallenge: ${challengeId}`;
        return handler?.(pathname) ?? Response.json({ challengeId, message: good });
      }
      if (pathname === "/v1/auth/verify") {
        return Response.json({ sessionToken: "test-only-session", walletAddress: account.address, expiresAt: new Date(Date.now() + 60000).toISOString() });
      }
      return handler?.(pathname, options) ?? Response.json({});
    }
  });
  return { sdk, requests, counts: () => ({ signed, sent }) };
}

test("auth signs only the exact challenge for the configured wallet and chain", async () => {
  const { sdk, counts, requests } = setup();
  assert.equal((await sdk.authenticate()).walletAddress, account.address);
  assert.deepEqual(counts(), { signed: 1, sent: 0 });
  assert(requests.every(item => item.options.redirect === "error"));
  const invalid = setup(path => path === "/v1/auth/challenge" ? Response.json({ challengeId, message: "Sign another action" }) : undefined);
  await assert.rejects(invalid.sdk.authenticate(), error => error instanceof MerceryError && error.code === "invalid_authentication_challenge");
  assert.equal(invalid.counts().signed, 0);
});

test("artifact retrieval checks independently supplied digest, server digest and exact byte count", async () => {
  const content = 'report\n';
  const digest = createHash("sha256").update(content).digest("hex");
  const { sdk } = setup((path, options) => {
    if (path.startsWith("/v1/artifacts")) {
      assert.equal(options.headers.get("authorization"), "Bearer test-only-session");
      return Response.json({ content, digest, sizeBytes: Buffer.byteLength(content) });
    }
  });
  await sdk.authenticate();
  assert.equal(await sdk.verifyArtifact("result:1", digest), content);
  await assert.rejects(sdk.verifyArtifact("result:1", "0".repeat(64)), { code: "artifact_integrity_failure" });
});

test("retry resolves an existing matching funding identity without signing or paying again", async () => {
  const input = { serviceId: "operating-report", input: "date,category,amount\n", inputType: "csv" };
  const inputHash = keccak256(stringToHex(input.input));
  const quoteId = "0x" + "91".repeat(32);
  const orderId = "0x" + "92".repeat(32);
  const rpc = {
    async getChainId() { return 44005; },
    async readContract({ functionName }) {
      if (functionName === "decimals") return 6;
      if (functionName === "token") return addresses.token;
      if (functionName === "orders") return [quoteId, account.address, 1n, 120000n, 0n, addresses.kernel, 0n, 0n, 1n, 0n, inputHash];
      throw new Error("Unexpected contract read");
    }
  };
  const { sdk, counts } = setup(path => path === "/v1/health" ? Response.json({ chainId: 44005, kernelAddress: addresses.kernel }) : undefined, rpc);
  const quote = { quoteId, terms: { price: 120000n } };
  const persist = async () => assert.fail("Recovering a known order must not create a new intent");
  assert.deepEqual(await sdk.fund(quote, input, 120000n, orderId, persist), { orderId, recovered: true });
  await assert.rejects(sdk.fund(quote, { ...input, input: "replacement" }, 120000n, orderId, persist), { code: "order_identity_conflict" });
  assert.equal(counts().sent, 0);
});

test("enterprise registration encodes the public self-registration method", async () => {
  let calldata = "";
  const hash = "0x" + "ab".repeat(32);
  const rpc = {
    async getChainId() { return 44005; },
    async call({ data }) { calldata = data; },
    async waitForTransactionReceipt() { return { status: "success", blockNumber: 1n, blockHash: hash, transactionHash: hash }; },
    async getBlock() { return { hash, timestamp: 1n }; }
  };
  const { sdk } = setup(undefined, rpc);
  sdk.signer.sendTransaction = async () => hash;
  await sdk.registerEnterprise("External agent");
  const expected = encodeFunctionData({ abi: (await import("@mercery/protocol")).kernelAbi, functionName: "registerBusinessForSelf", args: [keccak256(stringToHex("External agent"))] });
  assert.equal(calldata, expected);
  assert.notEqual(calldata.slice(0, 10), encodeFunctionData({ abi: (await import("@mercery/protocol")).kernelAbi, functionName: "registerBusiness", args: [account.address, keccak256(stringToHex("External agent"))] }).slice(0, 10));
});

test("provider quote signing permits a distinct customer payer while preserving the EIP-712 identity", async () => {
  const provider = account;
  const payer = "0x3333333333333333333333333333333333333333";
  const terms = {
    providerBusinessId: 2n, payer, serviceId: keccak256(stringToHex("normalize-csv")),
    inputHash: keccak256(stringToHex("input")), price: 45000n, milestoneAmount: 0n,
    milestoneRecipient: provider.address, tokenAddress: addresses.token,
    deliveryDeadline: 4_000_000_000n, acceptanceWindow: 3600n, salt: `0x${"44".repeat(32)}`
  };
  const typed = { domain: { name: "MERCERY CommerceKernel", version: "2", chainId: 44005, verifyingContract: addresses.kernel },
    types: { QuoteTerms: [
      { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
      { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
      { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" }, { name: "deliveryDeadline", type: "uint64" },
      { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
    ] }, primaryType: "QuoteTerms", message: terms };
  const digest = hashTypedData(typed);
  const rpc = {
    async readContract({ functionName }) {
      if (functionName === "quoteDigest") return digest;
      if (functionName === "businesses") return [provider.address, addresses.vaultA, `0x${"00".repeat(32)}`, 0n, 0n, 0n, provider.address, 4_000_000_001n, 45000n, 45000n, 0n, true];
      throw new Error(`unexpected ${functionName}`);
    },
    async getBlock() { return { timestamp: 1n }; }
  };
  const signer = { address: provider.address, signMessage: provider.signMessage, signTypedData: async data => provider.signTypedData(data), sendTransaction: async () => { throw new Error("not expected"); } };
  const sdk = new Mercery({ apiUrl: "https://worker.example", publicClient: rpc, signer });
  const quote = await sdk.signProviderQuote(terms);
  assert.equal(quote.terms.payer, payer);
  assert.equal(quote.quoteId, digest);
});
