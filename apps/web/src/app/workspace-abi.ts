import { kernelAbi } from "@mercery/protocol";

// UI-local additions match the corrected local CommerceKernel source. The shared
// protocol package is outside this web-only workstream and still carries V1 ABI.
export const workspaceKernelAbi = [
  ...kernelAbi,
  { type: "function", name: "nextBusinessId", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "businessOfOwner", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "registerBusinessForSelf", stateMutability: "nonpayable", inputs: [{ name: "nameHash", type: "bytes32" }], outputs: [{ name: "id", type: "uint256" }, { name: "vault", type: "address" }] },
  { type: "function", name: "quoteServicePermission", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }, { name: "serviceId", type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "quoteRecipientPermission", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }, { name: "recipient", type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "setQuoteServicePermission", stateMutability: "nonpayable", inputs: [{ name: "businessId", type: "uint256" }, { name: "serviceId", type: "bytes32" }, { name: "allowed", type: "bool" }], outputs: [] },
  { type: "function", name: "setQuoteRecipientPermission", stateMutability: "nonpayable", inputs: [{ name: "businessId", type: "uint256" }, { name: "recipient", type: "address" }, { name: "allowed", type: "bool" }], outputs: [] },
  { type: "function", name: "setPolicy", stateMutability: "nonpayable", inputs: [{ name: "businessId", type: "uint256" }, { name: "creditCap", type: "uint256" }, { name: "reserveFloor", type: "uint256" }], outputs: [] },
  { type: "function", name: "grantOperatorWithCumulativeLimit", stateMutability: "nonpayable", inputs: [{ name: "businessId", type: "uint256" }, { name: "operator", type: "address" }, { name: "perPurchaseCap", type: "uint256" }, { name: "exposureCap", type: "uint256" }, { name: "cumulativeCap", type: "uint256" }, { name: "expiry", type: "uint64" }], outputs: [] },
  { type: "function", name: "revokeOperator", stateMutability: "nonpayable", inputs: [{ name: "businessId", type: "uint256" }], outputs: [] },
  { type: "function", name: "setSupplierApproval", stateMutability: "nonpayable", inputs: [{ name: "debtorBusinessId", type: "uint256" }, { name: "creditorBusinessId", type: "uint256" }, { name: "serviceId", type: "bytes32" }, { name: "approved", type: "bool" }], outputs: [] },
  { type: "function", name: "settleDirect", stateMutability: "nonpayable", inputs: [{ name: "purchaseId", type: "bytes32" }], outputs: [] },
  { type: "function", name: "createQuoteV2", stateMutability: "nonpayable", inputs: [
    { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
    { name: "milestoneRecipient", type: "address" }, { name: "deliveryDeadline", type: "uint64" }, { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
  ], outputs: [{ name: "quoteId", type: "bytes32" }] },
  { type: "function", name: "quoteDigest", stateMutability: "view", inputs: [{ name: "terms", type: "tuple", components: [
    { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
    { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" }, { name: "deliveryDeadline", type: "uint64" },
    { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
  ] }], outputs: [{ name: "digest", type: "bytes32" }] },
  { type: "function", name: "fundOrderWithQuote", stateMutability: "nonpayable", inputs: [
    { name: "terms", type: "tuple", components: [
      { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
      { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
      { name: "milestoneRecipient", type: "address" }, { name: "tokenAddress", type: "address" }, { name: "deliveryDeadline", type: "uint64" },
      { name: "acceptanceWindow", type: "uint64" }, { name: "salt", type: "bytes32" }
    ] },
    { name: "signature", type: "bytes" }, { name: "orderId", type: "bytes32" }
  ], outputs: [{ name: "quoteId", type: "bytes32" }] },
  { type: "function", name: "quotes", stateMutability: "view", inputs: [{ name: "quoteId", type: "bytes32" }], outputs: [
    { name: "providerBusinessId", type: "uint256" }, { name: "payer", type: "address" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" },
    { name: "deadline", type: "uint64" }, { name: "acceptanceWindow", type: "uint64" }, { name: "milestoneRecipient", type: "address" },
    { name: "salt", type: "bytes32" }, { name: "funded", type: "bool" }
  ] },
  { type: "function", name: "orders", stateMutability: "view", inputs: [{ name: "orderId", type: "bytes32" }], outputs: [
    { name: "quoteId", type: "bytes32" }, { name: "payer", type: "address" }, { name: "providerBusinessId", type: "uint256" },
    { name: "price", type: "uint256" }, { name: "milestoneAmount", type: "uint256" }, { name: "milestoneRecipient", type: "address" },
    { name: "released", type: "uint256" }, { name: "refunded", type: "uint256" }, { name: "deadline", type: "uint64" },
    { name: "acceptanceEnd", type: "uint64" }, { name: "inputHash", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" },
    { name: "deliveredAt", type: "uint64" }, { name: "status", type: "uint8" }, { name: "milestoneAccepted", type: "bool" }
  ] },
  { type: "function", name: "commitPurchaseV2", stateMutability: "nonpayable", inputs: [
    { name: "purchaseId", type: "bytes32" }, { name: "debtorBusinessId", type: "uint256" }, { name: "creditorBusinessId", type: "uint256" },
    { name: "amount", type: "uint256" }, { name: "acceptBy", type: "uint64" }, { name: "deliveryDeadline", type: "uint64" },
    { name: "acceptanceWindow", type: "uint64" }, { name: "dueDate", type: "uint64" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "immediate", type: "bool" }
  ], outputs: [] },
  { type: "function", name: "purchases", stateMutability: "view", inputs: [{ name: "purchaseId", type: "bytes32" }], outputs: [
    { name: "debtorBusinessId", type: "uint256" }, { name: "creditorBusinessId", type: "uint256" }, { name: "amount", type: "uint256" },
    { name: "dueDate", type: "uint64" }, { name: "acceptBy", type: "uint64" }, { name: "deliveryDeadline", type: "uint64" },
    { name: "acceptanceDeadline", type: "uint64" }, { name: "acceptanceWindow", type: "uint64" }, { name: "serviceId", type: "bytes32" },
    { name: "inputHash", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }, { name: "reservedAmount", type: "uint256" },
    { name: "resolutionAmount", type: "uint256" }, { name: "immediate", type: "bool" }, { name: "debtorResolutionApproved", type: "bool" },
    { name: "creditorResolutionApproved", type: "bool" }, { name: "status", type: "uint8" }
  ] },
  { type: "function", name: "purchaseStatus", stateMutability: "view", inputs: [{ name: "purchaseId", type: "bytes32" }], outputs: [{ type: "uint8" }] },
  { type: "function", name: "orderStatus", stateMutability: "view", inputs: [{ name: "orderId", type: "bytes32" }], outputs: [{ type: "uint8" }] },
  { type: "function", name: "businessExposure", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }], outputs: [{ name: "pending", type: "uint256" }, { name: "open", type: "uint256" }] },
  { type: "function", name: "reservedImmediate", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "operatorCumulativeCap", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "operatorCumulativeCommitted", stateMutability: "view", inputs: [{ name: "businessId", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approvedSuppliers", stateMutability: "view", inputs: [{ name: "debtorBusinessId", type: "uint256" }, { name: "creditorBusinessId", type: "uint256" }, { name: "serviceId", type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "acceptPurchase", stateMutability: "nonpayable", inputs: [{ name: "purchaseId", type: "bytes32" }], outputs: [] },
  { type: "function", name: "deliverPurchase", stateMutability: "nonpayable", inputs: [{ name: "purchaseId", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }], outputs: [] },
  { type: "function", name: "acceptDeliveredPurchase", stateMutability: "nonpayable", inputs: [{ name: "purchaseId", type: "bytes32" }], outputs: [] },
  { type: "function", name: "cancelPendingPurchase", stateMutability: "nonpayable", inputs: [{ name: "purchaseId", type: "bytes32" }], outputs: [] },
  { type: "function", name: "expirePendingPurchase", stateMutability: "nonpayable", inputs: [{ name: "purchaseId", type: "bytes32" }], outputs: [] },
  { type: "function", name: "proposeMutualResolution", stateMutability: "nonpayable", inputs: [{ name: "purchaseId", type: "bytes32" }, { name: "payment", type: "uint256" }], outputs: [] },
  { type: "function", name: "approveMutualResolution", stateMutability: "nonpayable", inputs: [{ name: "purchaseId", type: "bytes32" }, { name: "payment", type: "uint256" }], outputs: [] },
  { type: "function", name: "hashBatch", stateMutability: "view", inputs: [{ name: "obligationIds", type: "bytes32[]" }, { name: "expiry", type: "uint64" }, { name: "salt", type: "bytes32" }], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "batchApprovals", stateMutability: "view", inputs: [{ name: "batchHash", type: "bytes32" }, { name: "businessId", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "batchApprovalEpoch", stateMutability: "view", inputs: [{ name: "batchHash", type: "bytes32" }, { name: "businessId", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approveBatch", stateMutability: "nonpayable", inputs: [{ name: "obligationIds", type: "bytes32[]" }, { name: "expiry", type: "uint64" }, { name: "salt", type: "bytes32" }], outputs: [] },
  { type: "function", name: "revokeBatch", stateMutability: "nonpayable", inputs: [{ name: "batchHash", type: "bytes32" }], outputs: [] },
  { type: "function", name: "executeBatch", stateMutability: "nonpayable", inputs: [{ name: "obligationIds", type: "bytes32[]" }, { name: "expiry", type: "uint64" }, { name: "salt", type: "bytes32" }], outputs: [] },
  { type: "event", name: "DeliverySubmitted", anonymous: false, inputs: [{ indexed: true, name: "orderId", type: "bytes32" }, { indexed: false, name: "deliveryHash", type: "bytes32" }] },
  { type: "event", name: "BusinessRegistered", anonymous: false, inputs: [{ indexed: true, name: "businessId", type: "uint256" }, { indexed: true, name: "owner", type: "address" }, { indexed: false, name: "vault", type: "address" }, { indexed: false, name: "nameHash", type: "bytes32" }] },
  { type: "event", name: "QuoteServicePermissionUpdated", anonymous: false, inputs: [{ indexed: true, name: "businessId", type: "uint256" }, { indexed: true, name: "serviceId", type: "bytes32" }, { indexed: false, name: "allowed", type: "bool" }] },
  { type: "event", name: "QuoteRecipientPermissionUpdated", anonymous: false, inputs: [{ indexed: true, name: "businessId", type: "uint256" }, { indexed: true, name: "recipient", type: "address" }, { indexed: false, name: "allowed", type: "bool" }] },
  { type: "event", name: "BatchApproved", anonymous: false, inputs: [{ indexed: true, name: "batchHash", type: "bytes32" }, { indexed: true, name: "businessId", type: "uint256" }, { indexed: false, name: "epoch", type: "uint256" }] },
  { type: "event", name: "BatchRevoked", anonymous: false, inputs: [{ indexed: true, name: "batchHash", type: "bytes32" }, { indexed: true, name: "businessId", type: "uint256" }, { indexed: false, name: "epoch", type: "uint256" }] },
  { type: "event", name: "QuoteCreated", anonymous: false, inputs: [{ indexed: true, name: "quoteId", type: "bytes32" }, { indexed: true, name: "providerBusinessId", type: "uint256" }, { indexed: false, name: "price", type: "uint256" }] },
  { type: "event", name: "PurchaseCommitted", anonymous: false, inputs: [{ indexed: true, name: "purchaseId", type: "bytes32" }, { indexed: true, name: "debtor", type: "uint256" }, { indexed: true, name: "creditor", type: "uint256" }, { indexed: false, name: "amount", type: "uint256" }] },
  { type: "event", name: "ObligationAccepted", anonymous: false, inputs: [{ indexed: true, name: "obligationId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }] },
  { type: "event", name: "PurchaseDelivered", anonymous: false, inputs: [{ indexed: true, name: "purchaseId", type: "bytes32" }, { indexed: false, name: "deliveryHash", type: "bytes32" }] },
  { type: "event", name: "PurchaseCancelled", anonymous: false, inputs: [{ indexed: true, name: "purchaseId", type: "bytes32" }, { indexed: false, name: "releasedExposure", type: "uint256" }, { indexed: false, name: "releasedReserve", type: "uint256" }] },
  { type: "event", name: "PurchaseResolved", anonymous: false, inputs: [{ indexed: true, name: "purchaseId", type: "bytes32" }, { indexed: false, name: "payment", type: "uint256" }, { indexed: false, name: "discharged", type: "uint256" }] },
  { type: "event", name: "DirectSettlement", anonymous: false, inputs: [{ indexed: true, name: "obligationId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }] },
  { type: "event", name: "BatchExecuted", anonymous: false, inputs: [{ indexed: true, name: "batchHash", type: "bytes32" }, { indexed: false, name: "gross", type: "uint256" }, { indexed: false, name: "residual", type: "uint256" }] }
] as const;

export const orderFundedEventAbi = [{ type: "event", name: "OrderFunded", anonymous: false, inputs: [
  { indexed: true, name: "orderId", type: "bytes32" }, { indexed: true, name: "quoteId", type: "bytes32" }, { indexed: false, name: "amount", type: "uint256" }
] }] as const;

export const vaultAbi = [
  { type: "function", name: "freeCash", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "reserveFloor", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "deposit", stateMutability: "nonpayable", inputs: [{ name: "amount", type: "uint256" }], outputs: [] },
  { type: "function", name: "withdrawFree", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], outputs: [] }
] as const;

export const transferEventAbi = [{ type: "event", name: "Transfer", anonymous: false, inputs: [
  { indexed: true, name: "from", type: "address" }, { indexed: true, name: "to", type: "address" }, { indexed: false, name: "value", type: "uint256" }
] }] as const;
