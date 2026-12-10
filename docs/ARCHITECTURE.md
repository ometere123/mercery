# Mercery architecture and deployed topology

This document describes the active V4 sources, retained infrastructure, and the evidence boundary of each layer.

## Deployment map

| Layer | Configuration | Evidence boundary |
| --- | --- | --- |
| Web client | Next.js 15 / React 19; project mercery; public URL https://mercery.vercel.app | Wallet connection, quote and order workspaces, responsive layouts, and user-authorized EVM calls. One real wallet lifecycle, including interrupted-response recovery and final acceptance, is verified. Vercel production serves the exact `aab6eaba938066634a2cedea8e68e7b7ec3bd0a1` source commit. |
| API | Cloudflare Worker mercery-api at https://mercery-api.delealufejoel.workers.dev | Wallet sessions, signed quotes, idempotent jobs, supplier workflows, artifact recovery, canonical receipt reconciliation, owner approvals, and signed financial records. Recovery event lookup uses bounded 1,000-block scans. The updated Worker is on V4; health/evidence/services/network endpoints report chain 44005 and the V4 kernel. |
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

## Active V4 contracts

Active kernel: 0xABA1d5Dd4D2753e1F91172d8F0551e9eA987CBA2, deployed at block 5322020. Its source is verified by QDay and byte-for-byte matched with local source. The active manifest includes exact senders, calldata, expected events and token transfers, runtime facts, liabilities, live policies, and current balances.

The kernel coordinates enterprise registration, vaults, operator permissions, service/recipient permissions, signed quote terms, customer escrow, milestone/final acceptance, refund transitions, supplier approvals, immediate reservations, deferred obligations, and participant-approved batch settlement. V4 vaults hold business tUSD8 and enforce the configured reserve floor. V3 and older addresses and receipts remain in the superseded manifests.

V4 A/B/C vaults and permissions are listed in the active manifest. The V3 free cash was moved only after its kernel escrow, kernel balance, exposure, and reservations were independently confirmed at zero. The migration receipts and conservation evidence are separate from the preserved V3 history. V4 now has three accepted service purchases and a verified net settlement; after that batch vault cash is A/B/C = 0/20,000/10,000 units.

## Durable commercial workflows

The Worker provides three deterministic services: normalization, operating analytics, and assurance checks. Each service consumes a saved input, produces inspectable artifacts, and commits its output digest to a canonical chain delivery event. The source data remains the responsibility of the submitting participant.

A customer-specific quote binds payer, service, input hash, amount, milestone recipient and deadline. The user wallet submits the token approval and funding transaction. The Worker checks the canonical receipt before running paid work. D1 stores the durable job, input digest, idempotency digest, tenant access, leases and artifacts so retries can recover the same order and output.

Supplier workflows link a debtor's accepted commercial purchase to supplier acceptance, deterministic execution, delivery, debtor acceptance, and a pending obligation. Only obligations from accepted purchases enter settlement. Three accepted A→B→C→A obligations were settled with the existing atomic net batch path; the detailed receipts and balance arithmetic are in the evidence directory.

Financial records bind owner signatures to canonical event identity and balanced journal lines. Each enterprise has an independent sequence and previous-hash link. Six V4 records book debtor payables and supplier receivables for the accepted purchases, and the enterprise reports remain balanced. Controller approvals are stored and signed by registered owners. The API record is an audit artifact, not a substitute for on-chain authorization.

## Current evidence boundary

The V4 manifest records 51 deployment, setup, migration, commercial, settlement, and public customer receipts. The saved active-chain run checks all 51 receipts, deployment/setup/migration/commercial/clearing state, exact calldata, canonical events, token transfers and balance effects, runtime, liabilities, live permissions, and the liquidity-constrained batch. `scripts/verify-public-customer-checkout.mjs` separately rechecks the four customer lifecycle receipts, recovery record, quote/order state, gas, and exact balance effects. After customer acceptance V4 has zero escrow and obligations and A/B/C vault balances of 0/20,000/35,000 units. The clearing batch began with zero V4 restricted escrow; the separate historical V3 batch preserved 120,000 units of restricted escrow.

The V4 signed-record verifier checks six new owner signatures, receipt bindings, hash-chain continuation, journals, and enterprise report heads. The historical V3 record evidence and V1 refund verifier remain available separately.

One public V4 customer order has completed the full wallet lifecycle: exact approval and funding, durable service execution, a simulated lost response, browser reload, replay of the same request, recovery of the original artifact, and final acceptance. The chain records one funding, delivery, and completion, and token liabilities reconcile to the final provider transfer. V4 refunds, mutual resolution, pending-purchase cancellation/expiry, and broader public workspace coverage remain open. The final source/evidence commit also needs to be pushed and matched to Vercel production; the full product gate remains open.
