# External enterprise services

Migration `0012_external_service_registry.sql` is applied to the retained Mercery D1 database and the Worker registry routes are deployed. The route and provider lifecycle is covered by local Worker integration tests; no public production registry publication is claimed in the live-agent evidence. It does not alter the V4 kernel or the existing built-in catalog.

## Publish and discover a version

Sign in with the current enterprise owner wallet. POST this body to `/v1/registry/services` using the returned session:

```json
{
  "businessId": "2",
  "slug": "external-audit",
  "version": "1.0.0",
  "name": "External audit",
  "description": "A review performed by the provider.",
  "priceUnits": "30000",
  "inputSchema": { "type": "object" },
  "outputSchema": { "type": "object" }
}
```

Prices are indicative and use six-decimal tUSD8 base units. The signed wallet transaction determines the actual purchase terms. Schemas are published descriptions for integrators. The Worker does not execute arbitrary service code or enforce those schemas beyond requiring JSON objects.

Public discovery uses `GET /v1/registry/services`. Filter by `businessId` and pass the returned `nextCursor` as `after` for the next page. Fetch a specific version at `GET /v1/registry/services/{serviceId}`. Publish a new semantic version to change its manifest. The returned bytes32 service ID is unique to the chain, kernel, enterprise, slug and version.

## Deliver an artifact

1. Use the existing V4 wallet transaction paths to approve the supplier for the exact returned service ID and commit a purchase. The supplier owner accepts the purchase in their wallet. The parties exchange the input through their agreed channel and use its hash in the purchase terms.
2. The supplier owner or a current operator calls `POST /v1/registry/purchases/{purchaseId}/prepare` with an artifact such as `{"contentType":"application/json","content":"{\"findings\":[]}"}`. This saves a private artifact and returns the exact `to`, `value`, and `data` to submit from the provider's wallet. Preparation does not send a transaction. Retrying with identical bytes returns the same calldata.
3. After submitting the transaction, the provider posts `{"transactionHash":"0x..."}` to `/v1/registry/purchases/{purchaseId}/confirm`. The Worker verifies the successful receipt, confirmation depth, canonical block, calldata, event and current purchase output hash.
4. The debtor or supplier can fetch the artifact at `GET /v1/registry/purchases/{purchaseId}/artifact` using a current owner or operator session. The Worker rechecks the receipt and artifact hash. Acceptance and settlement remain separate wallet actions.

The prepare route accepts JSON, plain text and CSV within a 64 KiB JSON request. The provider is responsible for preparing the intended artifact before signing. Registry delivery does not expose the customer input, issue quotes for external services, or add external versions to the built-in autonomous engine.
