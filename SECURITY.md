# MERCERY security notes

## Scope and trust boundaries

MERCERY currently targets QDay Aevum testnet and faucet-issued tUSD8. The verified financial authority is the on-chain CommerceKernel and its EnterpriseVaults. The browser, Worker, D1 rows, service outputs, and coordinator decisions are not authoritative until matched to chain receipts and contract state. A stored artifact digest proves only that bytes match that digest; it does not prove that the artifact is true or useful.

The corrected kernel source at `contracts/CommerceKernel.sol` is non-upgradeable. The live corrected address and its compiler-matched runtime are recorded in [EVIDENCE.md](EVIDENCE.md). The deployment manifest is still stale, so the complete financial state and release are not yet independently verified.

## Controls present in the current contract source

- tUSD8 uses six decimals and is bound to contract terms. Orders carry unique purchase identities, payer, provider, immutable amount and recipient allocations, deadlines, input commitment and delivery state.
- Milestone releases use the recipient fixed in the accepted quote. Refund and acceptance windows are checked against delivery and funding deadlines.
- Deferred supplier obligations reserve exposure and require an approved supplier/service pair. Immediate commitments reserve available cash. Pending cancellation, expiry and mutual resolution release exposure/reserves through explicit state transitions.
- Operator grants are business-scoped and contain expiry, per-purchase, cumulative and exposure limits. Quote service and recipient permissions are owner controlled. Revocation changes the operator epoch.
- Atomic clearing derives balances from accepted obligations, requires current approval from each participant, checks free cash, rejects replay/overlapping identities, and transfers through vaults in one non-reentrant transaction.
- Token transfer failures revert the whole settlement call. Solidity checked arithmetic and the bounded batch-size rule apply.

These are source-level observations, not a substitute for the regression suite or live receipt verification. The verifier now checks code, constructor values, transaction calldata, event arguments, token transfers, escrow liabilities, purchase exposure, immediate reserves, and clearing state. It remains blocked by the stale manifest until new deployment facts are integrated.

## Application and operations

- Do not expose deployer, owner, or operator private keys in browser bundles, public environment variables, Git, or evidence. Do not place the deployer key in Worker secrets.
- Worker credentials must be scoped to the minimum required route/function. The relayer is not part of user wallet signing unless explicitly deployed for a required runtime path.
- D1 records are indexes and workflow state, not proof of payment. Reconcile them with successful canonical receipts, expected contract events, exact tUSD8 `Transfer` logs, and current balances.
- Idempotency keys must bind to a canonical request digest and tenant. Leases must expire/recover safely; an ambiguous chain submission must be reconciled before retrying.
- Store customer artifacts with tenant authorization and return only the requesting authorized user or enterprise's artifact. Validate untrusted CSV/JSON and HTML-escape rendered content.

## Limits and unverified areas

- Classical ECDSA is used; MERCERY makes no post-quantum security claim.
- tUSD8 on this testnet is not represented as redeemable or as having real-world value. This is not a regulated clearing, lending, custody, or payment-guarantee service.
- Corrected CommerceKernel source verification is published by the Aevum explorer and matches the local Solidity file. This verifies the source submission for that kernel address; it does not verify the remaining contracts' deployment configuration or the complete product.
- The public application, authenticated tenant boundaries, durable workflow recovery, financial journals, and browser accessibility require end-to-end evidence before they can be treated as release controls.
- Third-party token behavior, RPC availability, reorganization handling, and testnet reset risk remain external dependencies.

Report security issues privately to the project owner before public disclosure. Do not include private keys, seed phrases, session secrets, customer files, or unredacted logs in issues or evidence.
