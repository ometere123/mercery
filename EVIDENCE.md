# MERCERY evidence ledger

Last independently checked: 2026-12-09 UTC. This ledger separates corrected-release observations from receipts of the superseded deployment. A receipt is not evidence of a product gate unless the corrected manifest binds its sender, destination, calldata, emitted events, tUSD8 transfers, and relevant before/after state.

## Corrected deployment: observed, release evidence incomplete

- Network RPC returned chain ID `44005`.
- Canonical token: `0x456569838f1d43009A91ebA4263147Afd7233483`; queried `decimals()` returned `6`.
- Corrected kernel: `0x2AC135a45985354122E757DA63cf4B95096B8D80`.
- RPC returned runtime code of 24,086 bytes. Its keccak256 is `0xc2f0bdb209f934d43dafc236670e00e6c5fe3e1797ddfc3a9a0578c4f5304350`.
- Current local source SHA-256: `8c50fd1ef87d28999ddec07ec3b4354fd799a46cf1d2d0a6802a88574d0738b3`.
- Foundry output compiled with solc `0.8.24+commit.e11b9ed9`, optimizer enabled for 200 runs, `viaIR: true`, Shanghai, IPFS metadata hash. Replacing the two kernel immutables with the live token and admin values made the local compiled runtime byte-for-byte equal to the observed runtime.
- Creation transaction: `0x150072c53420e81f5390236c9bc20b36533d7ad92c8ce0aeb6cbe76a74c43408`; block `5308004`; sender `0xe7DDfC3244c1FE0a619a7a8B763d872B9154313b`; contract creation (`to: null`). Its input begins with the exact local compiled creation bytecode and ends in the ABI encoding of the canonical token constructor argument.
- Reproducible Solidity Standard JSON input: [`docs/compiler-input-aevum-44005.json`](docs/compiler-input-aevum-44005.json), SHA-256 `12a3f44bc8f1fa52c7cce01ec99bb61e3c51129d18a25acc6feb2ab5d298272c`.
- Registered vault runtime matches the local compiled EnterpriseVault after substituting tUSD8, the corrected kernel, and the registered owner. Each is 2,853 bytes: A `0xd29eea44BA9a14AcC3690B852c3F29eE89fDFAAa` (runtime hash `0x1a02333590461bf5b171f0dbbafdfef7c2c3859af12168c71b05f35cb2c27176`); B `0x27Cbfafd3628cfD8bdC449f2C6555f76b7CDB93E` (`0xabfd7cce4d73634b6361f04b6298965aeb39d54cc4de0d2a566d8c9831e1f51e`); C `0x8674F05Aa97C1507934Ca35d2f23D935214e8Fd1` (`0xdcfa6a7b12b30cbebb199b5f261ca02b57f27150c59d2d89a1a3f4b7e061d9cf`). These are runtime comparisons, not separate explorer source-verification claims.

These observations establish the active kernel runtime/source match, its official source record, and the three vault runtime matches. They do **not** establish financial receipts, live order liabilities, settlement preconditions, app workflows, or complete release acceptance. The deployment manifest in this checkout still describes the superseded kernel, so `pnpm live:verify` correctly exits nonzero until the manifest integration is complete. Do not use the historical balances below as current balances.

## Official source verification

The QDay explorer v2 contract endpoint reports `is_verified: true` and `is_fully_verified: true` for the corrected kernel. It reports solc `v0.8.24+commit.e11b9ed9`, Shanghai, `viaIR: true`, optimizer enabled with 200 runs, and constructor argument `0x456569838f1d43009A91ebA4263147Afd7233483`. The returned source matches local `contracts/CommerceKernel.sol` after normalizing a trailing blank line; both source SHA-256 values are `8c50fd1ef87d28999ddec07ec3b4354fd799a46cf1d2d0a6802a88574d0738b3`.

The compatibility verification request returned GUID `2ac135a45985354122e757da63cf4b95096b8d806b19b5a9`, with status **Pass - Verified**. There is no current source-verification limitation for CommerceKernel. Explorer v2 vault endpoints return runtime/creation bytecode but no `is_verified`, `is_fully_verified`, or source field for the individual vault addresses; their runtime matches are therefore recorded separately above.

Explorer verified kernel page: [CommerceKernel `0x2AC135…B8D80`](https://explorer-test.qday.info/address/0x2AC135a45985354122E757DA63cf4B95096B8D80#code).

## Archived superseded deployment: `0x93464DE433e85Db3e0CEe486E1a7E72293FCDa1f`

The old kernel and its receipts are preserved for historical inspection only in the machine-readable [`aevum-44005-legacy.json`](deployments/aevum-44005-legacy.json) snapshot and the receipt ledger below. It is not the corrected release and cannot satisfy corrected-release gates.

- Kernel creation: `0xbcfbe2f5f370d4f75c361df0d8451ccf96e7e7cb9a5dd8d4032df5c428ac0fcf`; deployment block `5303653`.
- Historical vault addresses: A `0x6ED08E069C1C96eFd2575B22211A60a316855F09`, B `0x9D3fe3BdBe965513A340B17ede71f52d3D77107a`, C `0x7Bf093CC5C342d0049D203Bdf7Ba16aB4b4A6Ed9`.
- Vault creation receipts: A `0xd305ff07d6ed164fa72b225df2ff9151d89e6e8fc2a7fa65a8ca59507bdb8d71`; B `0x0bd63fa63f119a74b43d319768c0a168e2cf9469c790e600411be72343ce40f8`; C `0x840ccd58a3d093b6b90c524142caf35e20eaf0d2b69bbd96febc99e8ba41d6b6`.
- Old report flow: funding `0xedee8df15433829f115158cd2ba17d47a6e2e6db5f5c76f4d8e7c2eb40a514cc`; delivery `0xd0f66cd927d3ece6e24d05905c4da4f15cb8a6d6c840da9770a819a217b362b8`; milestone `0x73b293bd5c6ee0453e90b653886213673583e4487bbd303d8ffb3ff655900794`; final release `0x4432c32f58fc98a1de7be4a5d3b0ac3b01027fd02bcbcfa15c801252c95cb745`.
- Old accepted-purchase receipts: A→B commit `0xfa98006cc10ee07187a523a3f61dceb2836d0448f02ea0115dc6346139d88f5d`, accept `0x46e95dbaf9af278caa5f570806121d89639ef3f4c3f4b0dba9827e36045923f`; B→C commit `0xd6b6c2e6cc595ad44a531ac5ebddea9342b6c881ff5bd4eec5fde2d28bc99dff`, accept `0xd9e12b572e79caf7d5446c14c53a625c2c0e4b67f108d36598f5c7b710ad4c43`; C→A commit `0xf86fedcf4d09dffd8899e8e0991a2cd844e312720cc895d799de244f630ec1a5`, accept `0x8dd09211e012d5e13731776c53421d7693625a63e658d4fda137332a75b77c72`.
- Old batch execution receipt: `0xd319898a58d2d538ecfaf3d61b2bbc4c615d1577e48856b8dd8338b163b83bab`; recorded batch hash `0x26445f289a1a1215998b0509a24b377c2afc988434b9e7e785d22d7a99988582`.
- Old assurance flow: funding `0x7f919b6b1aefd6468ece0610327e2ffee01dfeb88760237e0200211e305a4a8a`; delivery `0xe9ccc043f1bca9a640d5e10c26784d5d71aaf9a59986e45e121d50001a3f2872`; milestone `0x36e246bbc5c4c6e361cf2d5a4388e778c2e09f2653d8e6828b6dae9978945ec8`; final release `0xb58b6248d935602f3c95a5ec0d55e89d7438c72866aca2a1bcd0d3aa6e662741`.
- Old recovery funding receipt: `0x9c8b35b3024b25721baad46efb6e173d549122c7fa669bd501b463d02577ace8`; order `0xbcf0951f6e9cad8c0a76d3c22ad21b91439d4c62eda7b2b88c8f08c47603a9b6`; duplicate retry had no second token transfer according to the archived report.

The old recovery fixture amount was **10,000 base units = 0.010000 tUSD8**, because tUSD8 has 6 decimals. It was never 10,000 tUSD8. The archived record says the old kernel held 10,000 units of restricted escrow at that snapshot; this must not be confused with enterprise treasury cash or used as a current balance assertion.

The old clearing numbers were gross `85,000` units (`0.085000` tUSD8) and residual `30,000` units (`0.030000` tUSD8). An independent review found that the archived prestate did not establish the required constrained-liquidity setup: the proposed debtor did not start with exactly the residual cash, and restricted customer escrow was not properly shown as a separate unchanged balance. The old batch receipt is retained, but it is not proof of the specified liquidity-constrained scenario.

## Evidence still required for corrected release

The corrected manifest must preserve this archive while describing the active contract and every current transaction. It must include all receipt senders, destinations and exact calldata; decoded event arguments; exact tUSD8 `Transfer` tuples; complete order and purchase liability snapshots; vault balances; and the clearing scenario's prestate, poststate, approvals, failed direct settlement calls, restricted escrow and measured gas. See [docs/VERIFICATION.md](docs/VERIFICATION.md). Until those facts are integrated and the verifier exits successfully, those financial and product claims remain unverified.
