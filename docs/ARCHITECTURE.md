# Architecture

```text
Wallet and browser
       │ signed session / user-authorized chain calls
       ▼
Next.js on Vercel ────── Cloudflare Worker API ────── D1
       │                         │                    │
       │                         ├── normalization    ├── idempotency records
       │                         ├── analytics        ├── leased jobs
       │                         └── assurance        ├── artifact metadata
       │                                              ├── chain event cursor
       └────────────────── Aevum 44005 ◄─────────────└── journals/decisions
                               ├── tUSD8
                               ├── CommerceKernel
                               └── EnterpriseVaults
```

## Financial authority

The corrected CommerceKernel is deployed at `0x2AC135a45985354122E757DA63cf4B95096B8D80`. It manages enterprise registrations, owner-scoped operators, signed quote terms, customer escrow, order delivery and acceptance/refund transitions, supplier approvals, pending exposure, reserved immediate commitments, deferred obligations, participant approvals, and atomic net settlement. EnterpriseVaults hold treasury tUSD8 and enforce owner free-cash withdrawal plus kernel-authorized transfers.

The contract source and runtime match under the published solc input and immutable token/admin values. Current receipt and liability evidence is not yet integrated into the active manifest. Thus this architecture describes implementation boundaries; it does not claim every deployed workflow is release-verified.

## Commercial workflow

The intended commercial path links independently callable normalization, analytics, and assurance services to durable jobs. A job should bind the request digest, tenant, provider, quote, order, output artifact digest, and chain receipts. A service result becomes a delivery only when its digest is submitted on chain by an authorized actor; a customer or debtor acceptance then causes the configured payout or obligation transition.

D1 coordinates job leases, API idempotency, artifacts, sessions, chain-event reconciliation, signed decisions, and balanced journals. D1 is never proof of payment or acceptance. On restart, the service must find the original request/order, reconcile its current on-chain state, and resume from the verified artifact without funding a second order.

## Reproducible contract evidence

Foundry is configured for solc `0.8.24`, optimizer enabled with 200 runs, `viaIR: true`, Shanghai, and IPFS metadata hash. The exact Solidity Standard JSON input is [`compiler-input-aevum-44005.json`](compiler-input-aevum-44005.json). [The verifier guide](VERIFICATION.md) defines the manifest fields and checks for exact creation arguments, live runtime, receipts, calldata, events, token transfers, balances, escrow liabilities, purchase exposure, and clearing pre/post state.

## Service implementation

Normalization validates bounded structured input and emits normalized records. Analytics derives deterministic totals and findings. Assurance evaluates declared rules and emits a separate report. Each service's output is an inspectable artifact with stable digest and explicit input binding. None is a claim of external commercial truth; consumers must review output under the service contract.
