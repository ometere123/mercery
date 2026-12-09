# MERCERY evidence

All links below target QDay Aevum testnet and are independently readable by an observer. Replace `/tx/<hash>` with `https://explorer-test.qday.info/tx/<hash>`.

## Hosted services

- Web: `https://mercery.vercel.app`
- Worker health: `https://mercery-api.delealufejoel.workers.dev/v1/health`
- Worker catalog: `https://mercery-api.delealufejoel.workers.dev/v1/services`
- Worker evidence: `https://mercery-api.delealufejoel.workers.dev/v1/evidence`
- Production Vercel deployment: `dpl_BZRuhVySBqDNbQaNbVkQETaStxcW` (`READY`)
- Cloudflare Worker deployment: `7c939a9c67bc4d4ba4b76068eaa38242`
- Public source: `https://github.com/ometere123/mercery` at commit `6980703`

## Core deployment

- Kernel creation: `0xbcfbe2f5f370d4f75c361df0d8451ccf96e7e7cb9a5dd8d4032df5c428ac0fcf`
- Kernel: `0x93464DE433e85Db3e0CEe486E1a7E72293FCDa1f`
- Vaults: A `0x6ED08E069C1C96eFd2575B22211A60a316855F09`, B `0x9D3fe3BdBe965513A340B17ede71f52d3D77107a`, C `0x7Bf093CC5C342d0049D203Bdf7Ba16aB4b4A6Ed9`
- Deployment block: `5303653`

## Commercial path

The report input digest is `1add2d649e9290d117416c05fec21023cdadf8df5119cfecfc08b711e702ac21`; deterministic output digest is `8fc3e81500d3deaced903eabff7b401c9b0e77892644a8a7b0b1f1f7ac65aea8`.

- Quote: `0x9435ef1f6e84787275b925e5b239a835728243655f48c42fc31357464c85a70d`
- Order: `0x991dd23c4b40b51d48f5bf4a5e41de826999cc3e913f6a8aa5847a60915850b4`
- Funding: `0xedee8df15433829f115158cd2ba17d47a6e2e6db5f5c76f4d8e7c2eb40a514cc`
- Delivery: `0xd0f66cd927d3ece6e24d05905c4da4f15cb8a6d6c840da9770a819a217b362b8`
- Milestone: `0x73b293bd5c6ee0453e90b653886213673583e4487bbd303d8ffb3ff655900794`
- Final payout: `0x4432c32f58fc98a1de7be4a5d3b0ac3b01027fd02bcbcfa15c801252c95cb745`

## Continuity recovery

The live recovery fixture uses quote `0xcf4090c9238ce9a54d15970c3b7e37622008c04ae99f501e23f5469a374ac56b6` and order `0xbcf0951f6e9cad8c0a76d3c22ad21b91439d4c62eda7b2b88c8f08c47603a9b6`. The submitted funding transaction is `0x9c8b35b3024b25721baad46efb6e173d549122c7fa669bd501b463d02577ace8`. After discarding the client response, the order was recovered from the kernel as Funded with 0.010000 tUSD8 escrowed. Reissuing the exact funding call reverted with `InvalidTerms` (`0x0256965f`), and no second `Transfer` event occurred. This recovery order remains intentionally funded so an observer can inspect the restricted escrow; the completed report and assurance orders have zero remaining escrow.

## Clearing

Accepted obligations are A→B `0.045000`, B→C `0.025000`, and C→A `0.015000` tUSD8. The exact batch hash is `0x26445f289a1a1215998b0509a24b377c2afc988434b9e7e785d22d7a99988582`, gross is `0.085000`, residual is `0.030000`, and execute transaction is `0xd319898a58d2d538ecfaf3d61b2bbc4c615d1577e48856b8dd8338b163b83bab`. Post-batch vault delta is A −0.030000, B +0.020000, C +0.010000.

## Reproducibility

Run `pnpm contracts:test`, `pnpm typecheck`, `pnpm build`, then read the manifest and query token balances/events from the deployment block in ≤1,000-block log ranges. Local tests use a separate mock token and are labeled accordingly.

