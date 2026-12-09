# MERCERY

MERCERY is an autonomous commercial workflow for enterprises that buy, perform, validate, accept, and settle work using tUSD8 on QDay Aevum. Its intended production stack is Next.js on Vercel, Cloudflare Workers with D1, deterministic service workers, and Solidity contracts built with Foundry.

## Network and active contract

- Network: QDay Aevum testnet, chain ID `44005`
- RPC: `https://rpc-test.qday.info`
- Explorer: `https://explorer-test.qday.info`
- Faucet: `https://faucet.qday.info`
- Gas token: `tQDAY`
- Settlement token: tUSD8, 6 decimals, `0x456569838f1d43009A91ebA4263147Afd7233483`
- Corrected CommerceKernel: `0x2AC135a45985354122E757DA63cf4B95096B8D80`
- EVM target: Shanghai

The prior kernel `0x93464DE433e85Db3e0CEe486E1a7E72293FCDa1f` is superseded. Its deployment and receipts remain in [`deployments/aevum-44005-legacy.json`](deployments/aevum-44005-legacy.json) and [EVIDENCE.md](EVIDENCE.md); they do not prove the corrected release. The active deployment manifest has not yet been integrated with all corrected deployment facts and must not be used as complete release evidence.

## Verification status

The corrected contract source and release verifier are under review. A live address or a successful build is not enough to establish a release gate. Current evidence gaps and the exact verifier requirements are recorded in [PROGRESS.md](PROGRESS.md), [EVIDENCE.md](EVIDENCE.md), and [docs/VERIFICATION.md](docs/VERIFICATION.md). No complete product, deployment, or clearing gate is claimed as passed here.

Financial values in manifests and receipts are base units unless explicitly formatted: `10,000` base units equals `0.010000` tUSD8. The historical recovery fixture was 0.01 tUSD8.

## Repository map

- `apps/web`: Next.js application
- `apps/api`: Cloudflare Worker API and D1 binding
- `migrations`: additive D1 migrations
- `packages/workers`: normalization, analytics, and assurance services
- `packages/commerce`: financial controller, decisions, journals, and reporting
- `contracts`, `script`, `test`: Solidity, deployment script, and Foundry tests
- `deployments`: chain deployment evidence; preserve old records when integrating a corrected release
- `scripts/verify-live.mjs`: fail-closed live verifier

## Local checks

```sh
pnpm install
pnpm typecheck
pnpm contracts:build
pnpm contracts:test
pnpm build
pnpm live:verify -- --self-test
```

The live verifier reads public chain state and uses no private key. A full live run requires a current deployment manifest with compiler settings, constructor arguments, transaction calldata, expected events and transfers, and clearing snapshots. It intentionally exits nonzero while that evidence is absent or stale. See [the verification guide](docs/VERIFICATION.md) for the manifest contract and reproducible compiler input steps.

## Security and scope

See [SECURITY.md](SECURITY.md) for trust boundaries and limits. This is testnet software using classical ECDSA and faucet-issued tUSD8; it makes no post-quantum, redemption, regulatory, or production-funds claim.
