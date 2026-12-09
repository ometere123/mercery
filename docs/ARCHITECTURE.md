# Architecture

```text
EVM wallet ── exact allowance/contract calls ──> QDay Aevum
     │                                             │
     └── Next.js / Vercel UI                       ├── tUSD8
             │                                     ├── CommerceKernel
             └── Cloudflare Worker API ── D1      └── EnterpriseVault A/B/C
                         │
                         └── deterministic TypeScript service workers
```

The browser reads canonical balances and receipts through viem. The API owns coordination metadata, single-use challenges, D1 indexes, job leases, artifact metadata, and reconciliation cursors. It never reports a payment from a client callback or database row alone.

CommerceKernel contains business registration, bounded operator grants, immutable quotes, escrow, delivery/acceptance/refund transitions, deferred supplier obligations, batch approvals, and derived net settlement. EnterpriseVault contains business tUSD8 and enforces owner-only free withdrawal plus kernel-only payout/clearing transfers.

The operating report parses CSV/JSON with explicit fields `date`, `category`, `amount`, and `description`, caps rows at 10,000, removes exact duplicate rows, computes cents with safe integers, creates category totals and anomalies, and returns JSON/HTML plus SHA-256 digests. The artifact digest is the delivery commitment; the customer acceptance is the commercial decision.

