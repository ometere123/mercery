# MERCERY architecture and deployed topology

This document describes the active V3 sources, retained infrastructure, and the evidence boundary of each layer.

## Deployment map

| Layer | Configuration | Evidence boundary |
| --- | --- | --- |
| Web client | Next.js 15 / React 19; project mercery; public URL https://mercery.vercel.app | Wallet connection, quote and order workspaces, responsive layouts, and user-authorized EVM calls. The production build from main is READY and the public origin returns HTTP 200. The public Worker evidence route returns the V3 kernel address on chain 44005. A real user-wallet purchase in the browser remains unverified. |
| API | Cloudflare Worker mercery-api at https://mercery-api.delealufejoel.workers.dev | Wallet sessions, signed quotes, idempotent jobs, supplier workflows, artifact recovery, canonical receipt reconciliation, owner approvals, and signed financial records. Worker targets the V3 kernel. |
| Database | Existing Cloudflare D1 database mercery, ID 5375e789-0ce8-49b3-8c04-1adbe15bef06 | Additive migrations define tenants, sessions, idempotency, jobs and leases, artifacts, chain events/transactions, approvals, decision records, journals, and exceptions. D1 is workflow state; the chain is authoritative for balances and contract state. |
| Financial network | QDay Aevum testnet, chain ID 44005 | Customer escrow, enterprise vaults, supplier obligations, immediate reservations, and atomic net settlement in tUSD8. |

The existing Worker, D1, Vercel project, and provisioned secrets are reused. No deployer private key is included in the Worker. Public network and deployment facts are in deployments/aevum-44005.json.

## Network and token units

- RPC https://rpc-test.qday.info; explorer https://explorer-test.qday.info; faucet https://faucet.qday.info.
- Gas token tQDAY.
- tUSD8 at 0x456569838f1d43009A91ebA4263147Afd7233483, six decimals.
- Solidity target Shanghai.
- 1 tUSD8 = 1,000,000 base units; 10,000 base units = 0.010000 tUSD8; 120,000 base units = 0.120000 tUSD8.

All financial API values are integer base-unit strings to preserve precision.

## V3 contracts

Active kernel: 0x1cea44fb36058316f5c72f460c269d053ac16583. Its V3 source is officially verified by the QDay explorer. The active manifest includes exact senders, calldata, expected events and token transfers, runtime facts, liabilities, and current balances.

The kernel coordinates enterprise registration, vaults, operator permissions, service/recipient permission, signed quote terms, customer escrow, milestone/final acceptance, refund transitions, supplier approvals, immediate reservations, deferred obligations, and participant-approved batch settlement. V3 vaults hold business tUSD8 and enforce the configured reserve floor.

V3 A/B/C vaults are listed in the active manifest. Historical V1 and V2 deployments and receipts remain preserved in separate files; they are not active contract configuration.

## Durable commercial workflows

The Worker provides three deterministic services: normalization, operating analytics, and assurance checks. Each service consumes a saved input, produces inspectable artifacts, and commits its output digest to a canonical chain delivery event. The source data remains the responsibility of the submitting participant.

A customer-specific quote binds payer, service, input hash, amount, milestone recipient and deadline. The user wallet submits the token approval and funding transaction. The Worker checks the canonical receipt before running paid work. D1 stores the durable job, input digest, idempotency digest, tenant access, leases and artifacts so retries can recover the same order and output.

Supplier workflows link a debtor's accepted commercial purchase to supplier acceptance, deterministic execution, delivery, debtor acceptance, and a pending obligation. Only obligations from accepted purchases enter settlement. Three accepted A→B→C→A obligations were settled with the existing atomic net batch path; the detailed receipts and balance arithmetic are in the evidence directory.

Financial records bind owner signatures to canonical event identity and balanced journal lines. Each enterprise has an independent sequence and previous-hash link. Controller approvals are stored and signed by registered owners. The API record is an audit artifact, not a substitute for on-chain authorization.

## Current evidence boundary

The live V3 verifier passed for the published 43-transaction evidence set at observed block 5317815. It reconciles the active kernel runtime, current order/purchase liabilities, token balance effects and clearing batch. The post-clearing V3 order is now completed, so kernel escrow is zero and vault balances are A 100,000, B 20,000 and C 30,000 base units.

The separate signed-record verifier checks ten decision chains, journal balance, owner signatures, report heads and approval signatures. The V1 refund verifier checks historical refund receipt and state.

Build and mock-backed browser passes do not prove the public wallet lifecycle. Final Vercel deployment alignment and a real wallet-driven browser transaction must be checked separately before the complete product gate can be declared.
