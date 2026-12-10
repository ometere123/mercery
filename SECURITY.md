# Mercery security notes

## Scope

Mercery currently targets QDay Aevum testnet and faucet-issued tUSD8. The active financial authority is the corrected V4 CommerceKernel at `0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2` and its registered V4 EnterpriseVaults. The browser, Worker, D1 rows, service outputs, approvals, and decision records supplement that authority; they do not replace contract state or canonical transaction receipts.

The V4 kernel source is officially verified by QDay (GUID `aba1d5dd4d2753e1f91172d8f0551e9ea987cba26b19eefd`), and the retrieved source matches the local Solidity file byte-for-byte. The V4 verifier matches runtime, immutable constructor values, registrations, event receipts, balance effects, liabilities, and live policies. Vault sources are runtime-matched; separate explorer source-verification claims are not made. V3, V2, and V1 addresses and receipts remain archived, and V3 free cash was migrated only after its liabilities and kernel balance were confirmed at zero.

## Controls in source and deployed workflows

- Orders bind unique IDs, payer, provider, amount, milestone recipient, input digest, and funding/delivery/acceptance windows.
- Milestones pay the immutable recipient authorized by the signed quote. The final payment uses the provider vault.
- Refund, cancellation, expiry, and mutual-resolution transitions are state checked and release their liabilities or exposure only through explicit transitions.
- Supplier and service approvals, operator expiry/revocation, per-purchase and cumulative limits, reserve floors, and immediate-payment reservations are owner controlled.
- Atomic clearing binds participant approvals to the batch hash and current business epoch, checks available cash, prevents replay/overlap, and executes token transfers atomically.
- The Worker verifies chain ID, token and decimals, successful canonical receipts, events, transfer logs, balance effects, and owner signatures before storing financial records.
- D1 idempotency binds authenticated actor and request digest. Durable workflow leases and tenant-scoped artifacts support restart and recovery.
- Owner-signed decision records are hash chained and contain balanced journal lines linked to source events.
- The external TypeScript SDK verifies network configuration, quote identity, artifact bytes, registry output hashes, funding limits, and existing-order recovery before requesting or broadcasting a wallet action. It never accepts a private key from the Worker or frontend.
- Registry manifests are immutable by chain/kernel/service ID. Provider preparation persists the artifact before returning exact wallet calldata; confirmation requires a canonical `PurchaseDelivered` event and matching output hash. Artifact reads recheck the current participant and receipt.
- Autonomous procurement persists the exact purchase identity, quote signature, nonce, signed transaction bytes, and submission state before any broadcast. Recovery rebroadcasts only those bytes and verifies the canonical `PurchaseCommitted` event, sender, policy, supplier approval, and owner binding. A missing or mismatched debtor operator causes escalation without a financial write.

These protections are covered by contract and API tests and by the published live evidence for the specific transactions recorded. They do not establish that every possible threat has been eliminated.

## Credential handling

- Never include deployer, owner, operator, session, Worker-authentication, or relayer secrets in Git or browser bundles.
- The deployer key remains in the protected build environment. The Worker stores only runtime secrets needed by its configured workflows; the relayer key is not used unless a runtime relaying path is explicitly enabled.
- Record-generation scripts read existing owner keys from the protected shell wallet file or environment and do not print them. Live evidence contains public addresses and signatures, not private keys.
- User payment transactions are signed by the user's connected wallet.

## Limits and remaining product checks

- V4 has a verified real supplier-workflow cycle, durable delivery recovery, signed financial records, and the liquidity-constrained clearing graph. That V4 batch started with zero restricted customer escrow; a separate historical V3 batch verifies a nonzero 120,000-unit escrow remained unchanged.
- One actual V4 public customer order was funded once, recovered after an interrupted API response using the same idempotency key/body/job, and delivered and accepted once. A separate verifier checks canonical receipts, exact events and token transfers, runtime, quote/order state, gas, and historical balance effects. V4 full/partial refund, immediate/direct settlement, cancellation/expiry and mutual-resolution fixtures are independently verified, but the full exception lifecycle has not been demonstrated through the public application.
- The Playwright workspace tests mock wallet/provider behavior; they do not prove the ordinary public browser wallet lifecycle.
- The API approval workflow persists a signed owner decision. That record alone does not execute or authorize an on-chain purchase; contract terms and current policy still govern actual spending.
- Service artifacts are deterministic outputs over submitted input. A digest proves byte identity, not the truth of the input or a real-world claim.
- This is a testnet product using faucet-issued tokens. No redeemability, investment, regulatory, production custody, or post-quantum security claim is made.

Supplier submission intent and service input are retained in the submitting browser to support recovery. The Worker also stores a version-scoped supplier intent before provider broadcast and supports authenticated cross-session recovery. Browser storage retention controls and physical mobile-wallet verification remain product-level follow-ups.

Wallet sign-out revokes the authenticated server session. Supplier purchase job and artifact reads recheck the current on-chain owner or active operator after checking the stored participant list. Completed jobs expose an authenticated endpoint to purge the submitting wallet's raw Worker input. Artifacts and audit records follow their own retention policies.

The requested ten-minute Cron Trigger is declared in source but is not attached in production: Cloudflare rejected the account-level update with error 10072 because the free account already has five triggers. The source `scheduled` handler remains available for attachment when an authorized slot exists; no unrelated trigger was deleted and no paid plan was introduced.
