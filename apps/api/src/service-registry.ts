import { encodeFunctionData, keccak256, stringToHex } from "viem";

const hashPattern = /^0x[0-9a-f]{64}$/;
const deliveryAbi = [{type: "function", name: "deliverPurchase", stateMutability: "nonpayable",
  inputs: [{ name: "purchaseId", type: "bytes32" }, { name: "deliveryHash", type: "bytes32" }], outputs: []}] as const;

export class RegistryError extends Error {
  constructor(public readonly status: number, public readonly code: string) { super(code); }
}
type Scope = { chainId: number; kernel: string };
type Business = { owner: string; operator: string; operatorExpiry: bigint; active: boolean };
type Purchase = { debtor: string; supplier: string; serviceId: string; inputHash: string; status: number; deadline: bigint; outputHash: string };
export type RegistryChain = {
  business(id: string): Promise<Business>;
  purchase(id: string): Promise<Purchase>;
  verifyDelivery(tx: string, purchaseId: string, outputHash: string): Promise<boolean>;
};
type ServiceRow = { service_id: string; business_id: string; slug: string; version: string; manifest: string; published_at: string };
type DeliveryRow = { service_id: string; debtor_business_id: string; input_hash: string; content: string; content_type: string; output_hash: string; transaction_hash: string | null };
const serviceView = (row: ServiceRow) => ({
  serviceId: row.service_id, businessId: row.business_id, slug: row.slug, version: row.version,
  manifest: JSON.parse(row.manifest), publishedAt: row.published_at
});

export function externalRegistry(db: D1Database, scope: Scope, chain: RegistryChain) {
  const keys = [scope.chainId, scope.kernel.toLowerCase()] as const;
  const service = (id: string) => db.prepare("SELECT * FROM external_service_versions WHERE chain_id=? AND kernel=? AND service_id=?")
    .bind(...keys, id).first<ServiceRow>();
  const delivery = (id: string) => db.prepare("SELECT * FROM external_service_deliveries WHERE chain_id=? AND kernel=? AND purchase_id=?")
    .bind(...keys, id).first<DeliveryRow>();
  const matchesPurchase = (row: DeliveryRow, purchase: Purchase) =>
    row.service_id === purchase.serviceId && row.debtor_business_id === purchase.debtor && row.input_hash === purchase.inputHash;
  async function actor(businessId: string, wallet: string, ownerOnly: boolean) {
    const b = await chain.business(businessId);
    if (b.owner.toLowerCase() !== wallet.toLowerCase() &&
        (ownerOnly || !b.active || b.operator.toLowerCase() !== wallet.toLowerCase() || b.operatorExpiry <= BigInt(Math.floor(Date.now() / 1000)))) {
      throw new RegistryError(404, "registry_resource_not_found");
    }
    return b;
  }
  return {
    async list(businessId: string | null, after: string | null) {
      if ((businessId !== null && !/^[1-9][0-9]{0,15}$/.test(businessId)) || (after !== null && !hashPattern.test(after))) {
        throw new RegistryError(400, "invalid_registry_filter");
      }
      const rows = await db.prepare(`SELECT * FROM external_service_versions WHERE chain_id=? AND kernel=?
        AND (? IS NULL OR business_id=?) AND service_id>? ORDER BY service_id LIMIT 21`)
        .bind(...keys, businessId, businessId, after ?? "").all<ServiceRow>();
      const items = rows.results.slice(0,20).map(serviceView);
      return { services: items, nextCursor: rows.results.length > 20 ? items.at(-1)!.serviceId : null };
    },
    async get(id: string) {
      const row = await service(id);
      if (!row) throw new RegistryError(404, "registry_resource_not_found");
      return serviceView(row);
    },
    async publish(wallet: string, body: unknown) {
      const value = body as Record<string, unknown> | null;
      if (!value || typeof value.businessId !== "string" || !/^[1-9][0-9]{0,15}$/.test(value.businessId) ||
          typeof value.slug !== "string" || !/^[a-z][a-z0-9-]{1,47}$/.test(value.slug) ||
          typeof value.version !== "string" || !/^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/.test(value.version) ||
          typeof value.name !== "string" || !value.name.trim() || value.name.length > 100 ||
          typeof value.description !== "string" || value.description.length > 1000 ||
          typeof value.priceUnits !== "string" || !/^[1-9][0-9]{0,17}$/.test(value.priceUnits)) {
        throw new RegistryError(400, "invalid_service_manifest");
      }
      for (const schema of [value.inputSchema, value.outputSchema]) {
        if (!schema || typeof schema !== "object" || Array.isArray(schema)) throw new RegistryError(400, "invalid_service_schema");
      }
      if (!(await actor(value.businessId, wallet, true)).active) throw new RegistryError(409, "service_business_inactive");
      const id = keccak256(stringToHex(JSON.stringify([...keys,value.businessId,value.slug,value.version])));
      const manifest = JSON.stringify({ name: value.name, description: value.description, priceUnits: value.priceUnits,
        inputSchema: value.inputSchema, outputSchema: value.outputSchema });
      await db.prepare(`INSERT INTO external_service_versions(chain_id,kernel,service_id,business_id,slug,version,manifest)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(chain_id,kernel,service_id) DO NOTHING`)
        .bind(...keys,id,value.businessId,value.slug,value.version,manifest).run();
      const saved = await service(id);
      if (!saved || saved.manifest !== manifest) throw new RegistryError(409, "service_version_immutable");
      return serviceView(saved);
    },
    async prepare(wallet: string, id: string, body: unknown) {
      const value = body as Record<string, unknown> | null;
      if (!value || typeof value.content !== "string" || !value.content.length ||
        typeof value.contentType !== "string" || !["application/json","text/plain","text/csv"].includes(value.contentType)) {
        throw new RegistryError(400, "invalid_delivery_artifact");
      }
      if (value.contentType === "application/json") {
        try { JSON.parse(value.content); } catch { throw new RegistryError(400, "invalid_delivery_artifact"); }
      }
      const purchase = await chain.purchase(id);
      const version = await service(purchase.serviceId);
      if (!version || version.business_id !== purchase.supplier) throw new RegistryError(404, "registry_resource_not_found");
      if (!(await actor(purchase.supplier,wallet,false)).active) throw new RegistryError(409, "service_business_inactive");
      if (purchase.status !== 2 || purchase.deadline <= BigInt(Math.floor(Date.now() / 1000))) {
        throw new RegistryError(409, "purchase_not_deliverable");
      }
      const outputHash = keccak256(stringToHex(value.content));
      await db.prepare(`INSERT INTO external_service_deliveries(chain_id,kernel,purchase_id,service_id,debtor_business_id,input_hash,content,content_type,output_hash)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(chain_id,kernel,purchase_id) DO NOTHING`)
        .bind(...keys,id,purchase.serviceId,purchase.debtor,purchase.inputHash,value.content,value.contentType,outputHash).run();
      const saved = await delivery(id);
      if (!saved || !matchesPurchase(saved, purchase) || saved.output_hash !== outputHash || saved.content_type !== value.contentType) throw new RegistryError(409, "delivery_artifact_immutable");
      return { purchaseId: id, outputHash, to: scope.kernel, value: "0",
        data: encodeFunctionData({ abi: deliveryAbi, functionName: "deliverPurchase", args: [id as `0x${string}`,outputHash] }) };
    },
    async confirm(wallet: string, id: string, tx: unknown) {
      if (typeof tx !== "string" || !hashPattern.test(tx)) throw new RegistryError(400, "invalid_delivery_transaction");
      const [purchase, saved] = await Promise.all([chain.purchase(id),delivery(id)]);
      if (!saved || !matchesPurchase(saved, purchase)) throw new RegistryError(404, "registry_resource_not_found");
      await actor(purchase.supplier,wallet,false);
      if (purchase.outputHash !== saved.output_hash || !await chain.verifyDelivery(tx,id,saved.output_hash)) {
        throw new RegistryError(409, "delivery_unconfirmed");
      }
      await db.prepare("UPDATE external_service_deliveries SET transaction_hash=? WHERE chain_id=? AND kernel=? AND purchase_id=?")
        .bind(tx,...keys,id).run();
      return { purchaseId: id, outputHash: saved.output_hash, transactionHash: tx };
    },
    async artifact(wallet: string, id: string) {
      const [purchase, saved] = await Promise.all([chain.purchase(id),delivery(id)]);
      if (!saved?.transaction_hash || !matchesPurchase(saved, purchase)) throw new RegistryError(404, "registry_resource_not_found");
      try { await actor(purchase.debtor,wallet,false); }
      catch (error) {
        if (!(error instanceof RegistryError)) throw error;
        await actor(purchase.supplier,wallet,false);
      }
      if (purchase.outputHash !== saved.output_hash || keccak256(stringToHex(saved.content)) !== saved.output_hash ||
        !await chain.verifyDelivery(saved.transaction_hash,id,saved.output_hash)) throw new RegistryError(409, "delivery_unconfirmed");
      return { purchaseId: id, outputHash: saved.output_hash, contentType: saved.content_type, content: saved.content,
        transactionHash: saved.transaction_hash };
    }
  };
}
