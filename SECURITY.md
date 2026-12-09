# MERCERY security notes

## Scope

MERCERY currently targets QDay Aevum testnet and faucet-issued tUSD8. The active financial authority is the V3 CommerceKernel and its registered EnterpriseVaults. The browser, Worker, D1 rows, service outputs, approvals, and decision records supplement that authority; they do not replace contract state or canonical transaction receipts.

The kernel source is officially verified by the QDay explorer and matches the active deployed runtime after immutable constructor values are applied. The three vaults match their compiled runtime and configured immutable values; separate official source verification is not claimed for them. V1 and V2 addresses and receipts remain archived as historical deployments.

## Controls in source and deployed workflows

- Orders bind unique IDs, payer, provider, amount, milestone recipient, input digest, and funding/delivery/acceptance windows.
- Milestones pay the immutable recipient authorized by the signed quote. The final payment uses the provider vault.
- Refund, cancellation, expiry, and mutual-resolution transitions are state checked and release their liabilities or exposure only through explicit transitions.
- Supplier and service approvals, operator expiry/revocation, per-purchase and cumulative limits, reserve floors, and immediate-payment reservations are owner controlled.
- Atomic clearing binds participant approvals to the batch hash and current business epoch, checks available cash, prevents replay/overlap, and executes token transfers atomically.
- The Worker verifies chain ID, token and decimals, successful canonical receipts, events, transfer logs, balance effects, and owner signatures before storing financial records.
- D1 idempotency binds authenticated actor and request digest. Durable workflow leases and tenant-scoped artifacts support restart and recovery.
- Owner-signed decision records are hash chained and contain balanced journal lines linked to source events.

These protections are covered by contract and API tests and by the published live evidence for the specific transactions recorded. They do not establish that every possible threat has been eliminated.

## Credential handling

- Never include deployer, owner, operator, session, Worker-authentication, or relayer secrets in Git or browser bundles.
- The deployer key remains in the protected build environment. The Worker stores only runtime secrets needed by its configured workflows; the relayer key is not used unless a runtime relaying path is explicitly enabled.
- Record-generation scripts read owner keys from environment variables and do not print them. Live evidence contains public addresses and signatures, not private keys.
- User payment transactions are signed by the user's connected wallet.

## Limits and remaining product checks

- The public browser has not yet been verified with a real wallet sending an Aevum transaction. The Playwright tests mock wallet/provider behavior.
- The API approval workflow persists a signed owner decision. That record alone does not execute or authorize an on-chain purchase; contract terms and current policy still govern actual spending.
- Service artifacts are deterministic outputs over submitted input. A digest proves byte identity, not the truth of the input or a real-world claim.
- This is a testnet product using faucet-issued tokens. No redeemability, investment, regulatory, production custody, or post-quantum security claim is made.
