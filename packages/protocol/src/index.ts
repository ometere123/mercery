export const chain = {
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc-test.qday.info"] } },
  blockExplorers: { default: { name: "Aevum Explorer", url: "https://explorer-test.qday.info" } }
} as const;

export const addresses = {
  token: "0x456569838f1d43009A91ebA4263147Afd7233483" as `0x${string}`,
  kernel: "0x93464DE433e85Db3e0CEe486E1a7E72293FCDa1f" as `0x${string}`
};

export const tokenAbi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }], outputs: [{ type: "uint256" }] }
] as const;

export const kernelAbi = [
  { type: "function", name: "admin", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "totalEscrow", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "vaultOf", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }], outputs: [{ type: "address" }] },
  { type: "function", name: "freeCash", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "businesses", stateMutability: "view", inputs: [{ name: "id", type: "uint256" }], outputs: [
    { name: "owner", type: "address" }, { name: "vault", type: "address" }, { name: "nameHash", type: "bytes32" },
    { name: "creditCap", type: "uint256" }, { name: "openExposure", type: "uint256" }, { name: "pendingExposure", type: "uint256" },
    { name: "operator", type: "address" }, { name: "operatorExpiry", type: "uint64" }, { name: "operatorPerPurchaseCap", type: "uint256" },
    { name: "operatorExposureCap", type: "uint256" }, { name: "operatorEpoch", type: "uint256" }, { name: "active", type: "bool" }
  ] },
  { type: "function", name: "createQuote", stateMutability: "nonpayable", inputs: [
    { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
    { name: "deadline", type: "uint64" }, { name: "acceptanceEnd", type: "uint64" }, { name: "salt", type: "bytes32" }
  ], outputs: [{ name: "quoteId", type: "bytes32" }] },
  { type: "function", name: "fundOrder", stateMutability: "nonpayable", inputs: [{ name: "quoteId", type: "bytes32" }, { name: "orderId", type: "bytes32" }], outputs: [] },
  { type: "function", name: "submitDelivery", stateMutability: "nonpayable", inputs: [{ name: "orderId", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }], outputs: [] },
  { type: "function", name: "acceptMilestone", stateMutability: "nonpayable", inputs: [{ name: "orderId", type: "bytes32" }], outputs: [] },
  { type: "function", name: "acceptFinal", stateMutability: "nonpayable", inputs: [{ name: "orderId", type: "bytes32" }], outputs: [] },
  { type: "function", name: "claimExpired", stateMutability: "nonpayable", inputs: [{ name: "orderId", type: "bytes32" }], outputs: [] },
  { type: "event", name: "OrderFunded", anonymous: false, inputs: [{ indexed: true, name: "orderId", type: "bytes32" }, { indexed: true, name: "quoteId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }] },
  { type: "event", name: "MilestoneAccepted", anonymous: false, inputs: [{ indexed: true, name: "orderId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }] },
  { type: "event", name: "OrderCompleted", anonymous: false, inputs: [{ indexed: true, name: "orderId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }] },
  { type: "event", name: "OrderRefunded", anonymous: false, inputs: [{ indexed: true, name: "orderId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }] },
  { type: "event", name: "BatchExecuted", anonymous: false, inputs: [{ indexed: true, name: "batchHash", type: "bytes32" }, { indexed: false, name: "gross", type: "uint256" }, { indexed: false, name: "residual", type: "uint256" }] }
] as const;

export const explorerTx = (hash: string) => `${chain.blockExplorers.default.url}/tx/${hash}`;
export const explorerAddress = (address: string) => `${chain.blockExplorers.default.url}/address/${address}`;

export const formatTusd8 = (units: bigint | string | number) => {
  const value = BigInt(units);
  const whole = value / 1_000_000n;
  const fractional = (value % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return fractional ? `${whole}.${fractional} tUSD8` : `${whole} tUSD8`;
};

