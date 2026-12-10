import { keccak256, stringToHex } from "viem";
import type { ProcurementDriver } from "./commercial-adapter";

type Proof = { txHash: string; logIndex: number };
export type TickProof = { purchaseId: string; stageIndex?: number; commitment: Proof; acceptance?: Proof };
export type ConfirmedPurchase = {
  debtor: string; supplier: string; service: string; input: string; amount: bigint;
  expiresAt: number; status: number; immediate: boolean;
};
export type DriverChain = {
  purchase(proof: TickProof): Promise<ConfirmedPurchase>;
  deliver(purchaseId: string, input: string): Promise<void>;
  accepted(proof: TickProof, amount: bigint): Promise<string | null>;
  bind(purchaseId: string, orderId: string): Promise<void>;
};

export function parseTickProof(body: unknown): TickProof {
  const value = body as Partial<TickProof> | null;
  const hash = (input: unknown): input is string => typeof input === "string" && /^0x[\da-f]{64}$/i.test(input);
  const valid = (proof: Proof | undefined): proof is Proof =>
    !!proof && hash(proof.txHash) && Number.isSafeInteger(proof.logIndex) && proof.logIndex >= 0;
  if (!value || !hash(value.purchaseId) || (value.stageIndex !== undefined && (!Number.isSafeInteger(value.stageIndex) || value.stageIndex < 0 || value.stageIndex > 2)) || !valid(value.commitment) ||
      (value.acceptance !== undefined && !valid(value.acceptance))) throw new Error("invalid_commercial_purchase_proof");
  const normalize = (proof: Proof) => ({ txHash: proof.txHash.toLowerCase(), logIndex: proof.logIndex });
  return { purchaseId: value.purchaseId.toLowerCase(), ...(value.stageIndex === undefined ? {} : { stageIndex: value.stageIndex }), commitment: normalize(value.commitment),
    ...(value.acceptance && { acceptance: normalize(value.acceptance) }) };
}

// The owner submits the commitment and supplier acceptance remains owner-only.
// The Worker can execute delivery, but never originates a financial commitment.
export function reconciledProcurement(proof: TickProof, chain: DriverChain): ProcurementDriver {
  const quoteId = `${proof.commitment.txHash}:${proof.commitment.logIndex}`;
  const expectedStages = ["normalization", "analytics", "assurance"] as const;
  const expectedServices = ["normalize-csv", "operating-report", "assurance-check"] as const;
  const expectedStage = expectedStages[proof.stageIndex ?? 0];
  const expectedService = expectedServices[proof.stageIndex ?? 0];
  const matches = (purchase: ConfirmedPurchase, businessId: string, input: string) =>
    purchase.debtor === businessId && purchase.service === expectedService && purchase.input === keccak256(stringToHex(input)).toLowerCase() && !purchase.immediate;
  return {
    async quotes(run, stage, input) {
      if (stage !== expectedStage) return [];
      const purchase = await chain.purchase(proof);
      if (!matches(purchase, run.business_id, input) || ![1, 2, 3].includes(purchase.status)) return [];
      return [{ id: quoteId, purchaseId: proof.purchaseId, supplierId: purchase.supplier,
        serviceId: purchase.service, amount: purchase.amount, expiresAt: purchase.expiresAt, mode: "deferred" }];
    },
    async advance(run, intent, input, options) {
      if (intent.id !== proof.purchaseId || intent.quoteId !== quoteId) return { status: "pending" };
      const purchase = await chain.purchase(proof);
      if (!matches(purchase, run.business_id, input) || purchase.amount !== BigInt(intent.amount) ||
          purchase.supplier !== intent.supplierId) return { status: "failed", reason: "supplier_commitment_mismatch" };
      if ([7, 8].includes(purchase.status)) return { status: "failed", reason: "supplier_commitment_closed" };
      await chain.bind(proof.purchaseId, run.order_id);
      if (purchase.status === 2 && !options.reconcileOnly && purchase.expiresAt > options.now) {
        await chain.deliver(proof.purchaseId, input);
      }
      if ([4, 5, 6].includes(purchase.status) && proof.acceptance) {
        const artifact = await chain.accepted(proof, purchase.amount);
        if (artifact) return { status: "complete", artifact, cost: purchase.amount };
      }
      return { status: "pending" };
    }
  };
}
