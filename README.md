# MERCERY

MERCERY is an Aevum-native commercial network for autonomous enterprises. It composes a real deterministic operating-report service with escrowed customer payments, bounded delegated procurement, recoverable purchase identity, separate enterprise vaults, and consented atomic debt clearing.

The public financial authority is the deployed `CommerceKernel` and one isolated `EnterpriseVault` per demonstration business. The app and API coordinate work and evidence; they cannot manufacture a payment, acceptance, obligation, or settlement.

## Public release

- Web: [mercery.vercel.app](https://mercery.vercel.app)
- API: [Worker health](https://mercery-api.delealufejoel.workers.dev/v1/health) · [services](https://mercery-api.delealufejoel.workers.dev/v1/services) · [evidence](https://mercery-api.delealufejoel.workers.dev/v1/evidence)
- Source: [github.com/ometere123/mercery](https://github.com/ometere123/mercery); deployment manifest and reproducible build settings are published alongside it.

## Live testnet

- Chain: QDay Aevum Testnet, chain ID `44005`
- RPC: `https://rpc-test.qday.info`
- Explorer: `https://explorer-test.qday.info`
- Faucet: `https://faucet.qday.info`
- Gas: `tQDAY`
- Canonical settlement token: `tUSD8`, 6 decimals, `0x456569838f1d43009A91ebA4263147Afd7233483`
- Kernel: `0x93464DE433e85Db3e0CEe486E1a7E72293FCDa1f`
- Deployment block: `5303653`

The complete manifest, public addresses, balances, and transaction evidence are in [`deployments/aevum-44005.json`](deployments/aevum-44005.json). The reference fixture is scaled to 0.12/0.02/0.10 tUSD8 units so the evidence fits the provisioned faucet balance while retaining the specification’s terms and netting ratios.

## Development

```bash
pnpm install
pnpm typecheck
pnpm contracts:build
pnpm contracts:test
pnpm build
```

Local Foundry tests use Anvil-style cheatcodes and a local mock token only. They are never presented as public Aevum receipts. Live verification reads chain state and requires no private key.

```bash
export PATH="$HOME/.foundry/bin:$PATH"
anvil --fork-url https://rpc-test.qday.info --chain-id 440050 --hardfork shanghai --port 8555
forge test -vvv
```

The web app is in `apps/web`, the Worker API in `apps/api`, deterministic workers in `packages/workers`, shared chain ABI/config in `packages/protocol`, and accounting/netting functions in `packages/commerce`. D1 migrations are in `migrations/`.

## Service and finance walkthrough

1. Open the web app, connect an EVM wallet, and switch to Aevum `44005`.
2. Run the operating-report worker with a bounded CSV. It returns JSON/HTML, input/output SHA-256 digests, duplicate count, totals, and anomaly findings.
3. Review an exact quote. Funding uses an exact tUSD8 allowance and the kernel’s `fundOrder`; the UI waits for a receipt.
4. The assigned provider commits the artifact digest. The customer explicitly accepts the milestone and final allocation; timeout refund remains available.
5. Three accepted supplier obligations are consented to by their participant owners. The batch derives net positions and transfers 0.030000 tUSD8 residual for 0.085000 tUSD8 gross.
6. Reconcile token balances and event receipts from the manifest. A failed or pending receipt is never displayed as completed.

## Deployment

The source is Shanghai-targeted, non-upgradeable, optimizer-enabled Solidity 0.8.24. A production deployment needs a dedicated Cloudflare D1 ID, Worker secrets (`SESSION_SECRET`, optionally `RELAYER_PRIVATE_KEY`), and Vercel public variables from `.env.example`. Never place a deployer, owner, or operator private key in browser variables, Git, Worker environment variables, evidence, or screenshots.

This is testnet software. It is not a lender, regulated clearing house, payment guarantee, or claim of native post-quantum signatures. The current account layer is classical ECDSA and tUSD8 has no redeemable real-world value.

