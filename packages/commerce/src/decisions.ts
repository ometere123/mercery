export type DecisionBody = Readonly<{
  enterpriseId: string;
  sequence: number;
  previousHash: string | null;
  recordedAt: number;
  policy: unknown;
  input: unknown;
  action: unknown;
  outcome: unknown;
}>;

export type WalletSignature = Readonly<{
  scheme: "eip191" | "custom";
  signer: string;
  signature: string;
  signedPayloadHash: string;
}>;

export type DecisionRecord = DecisionBody & Readonly<{
  payloadHash: string;
  hash: string;
  walletSignature?: WalletSignature;
}>;

const encoder = new TextEncoder();
const HEX_32 = /^0x[0-9a-f]{64}$/i;

function normalize(value: unknown, ancestors = new Set<object>()): unknown {
  if (typeof value === "bigint") return { $bigint: value.toString() };
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical data cannot contain non-finite numbers");
    return value;
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) throw new Error("canonical data cannot be cyclic");
    ancestors.add(value);
    const result = value.map(item => normalize(item, ancestors));
    ancestors.delete(value);
    return result;
  }
  if (typeof value === "object") {
    const object = value as Record<string, unknown>;
    if (ancestors.has(object)) throw new Error("canonical data cannot be cyclic");
    ancestors.add(object);
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(object).sort()) {
      const item = object[key];
      if (item === undefined || typeof item === "function" || typeof item === "symbol") {
        throw new Error(`canonical data has unsupported field: ${key}`);
      }
      result[key] = normalize(item, ancestors);
    }
    ancestors.delete(object);
    return result;
  }
  throw new Error("canonical data has unsupported value");
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value));
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return `0x${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

function validateBody(body: DecisionBody): void {
  if (!body.enterpriseId) throw new Error("enterpriseId is required");
  if (!Number.isSafeInteger(body.sequence) || body.sequence < 1) throw new Error("sequence must start at 1");
  if (!Number.isSafeInteger(body.recordedAt) || body.recordedAt < 0) throw new Error("recordedAt must be a non-negative safe integer");
  if (body.sequence === 1 && body.previousHash !== null) throw new Error("first decision must have a null previous hash");
  if (body.sequence > 1 && (!body.previousHash || !HEX_32.test(body.previousHash))) throw new Error("subsequent decision requires a 32-byte previous hash");
  canonicalJson(body);
}

export async function decisionPayloadHash(body: DecisionBody): Promise<string> {
  validateBody(body);
  return sha256Hex(canonicalJson(body));
}

/** Stable text for a wallet to sign; the record's wallet fields do not alter it. */
export function decisionSignaturePayload(record: Pick<DecisionRecord, "payloadHash">): string {
  if (!HEX_32.test(record.payloadHash)) throw new Error("invalid decision payload hash");
  return `MERCERY_DECISION_V1:${record.payloadHash.toLowerCase()}`;
}

export async function createDecisionRecord(body: DecisionBody, walletSignature?: WalletSignature): Promise<DecisionRecord> {
  const payloadHash = await decisionPayloadHash(body);
  if (walletSignature) {
    if (!walletSignature.signer || !walletSignature.signature) throw new Error("incomplete wallet signature");
    if (walletSignature.signedPayloadHash.toLowerCase() !== payloadHash.toLowerCase()) throw new Error("signature is bound to another decision payload");
  }
  const chainMaterial = { payloadHash, walletSignature: walletSignature ?? null };
  const hash = await sha256Hex(canonicalJson(chainMaterial));
  return Object.freeze({ ...body, payloadHash, hash, ...(walletSignature ? { walletSignature: Object.freeze({ ...walletSignature }) } : {}) });
}

export type ChainVerification = Readonly<{ valid: boolean; index?: number; reason?: string }>;

export async function verifyDecisionChain(records: readonly DecisionRecord[]): Promise<ChainVerification> {
  let previous: DecisionRecord | undefined;
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    try {
      const body: DecisionBody = {
        enterpriseId: record.enterpriseId,
        sequence: record.sequence,
        previousHash: record.previousHash,
        recordedAt: record.recordedAt,
        policy: record.policy,
        input: record.input,
        action: record.action,
        outcome: record.outcome,
      };
      if (record.sequence !== index + 1) return { valid: false, index, reason: "non_contiguous_sequence" };
      if (previous && (record.enterpriseId !== previous.enterpriseId || record.previousHash?.toLowerCase() !== previous.hash.toLowerCase())) {
        return { valid: false, index, reason: "broken_previous_hash" };
      }
      if (!previous && record.previousHash !== null) return { valid: false, index, reason: "invalid_genesis_link" };
      const payloadHash = await decisionPayloadHash(body);
      if (payloadHash.toLowerCase() !== record.payloadHash.toLowerCase()) return { valid: false, index, reason: "payload_tampered" };
      if (record.walletSignature && record.walletSignature.signedPayloadHash.toLowerCase() !== payloadHash.toLowerCase()) {
        return { valid: false, index, reason: "signature_payload_mismatch" };
      }
      const hash = await sha256Hex(canonicalJson({ payloadHash, walletSignature: record.walletSignature ?? null }));
      if (hash.toLowerCase() !== record.hash.toLowerCase()) return { valid: false, index, reason: "record_hash_mismatch" };
      previous = record;
    } catch {
      return { valid: false, index, reason: "invalid_record" };
    }
  }
  return { valid: true };
}
