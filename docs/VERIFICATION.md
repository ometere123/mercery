# Contract and financial verification

This guide covers the active V3 Aevum verifier, signed record evidence, historical refund verification, and remaining public product checks.

## Network and units

The active deployment is QDay Aevum testnet, chain ID 44005, RPC https://rpc-test.qday.info, explorer https://explorer-test.qday.info, deployment block 5312495. Canonical tUSD8 is 0x456569838f1d43009A91ebA4263147Afd7233483 with 6 decimals; gas is paid in tQDAY.

Amounts in manifests and evidence are base units. 1 tUSD8 = 1,000,000 base units. In particular, 10,000 base units is 0.010000 tUSD8, not 10,000 tUSD8.

## Source and runtime verification

Active kernel: 0x1cea44fb36058316f5c72f460c269d053ac16583. Exact Solidity source is contracts/CommerceKernel.sol. The active compiler input is compiler-input-aevum-44005.json. It records solc 0.8.24+commit.e11b9ed9, optimizer 200, viaIR, Shanghai, and IPFS bytecode metadata.

The QDay explorer returned Pass - Verified for V3 kernel source, GUID 1cea44fb36058316f5c72f460c269d053ac165836b19c6e2. The verifier checks local source and compiler-input hashes, exact constructor args, runtime size/hash and immutable substitutions. Vaults are matched to compiled runtime and configured immutable values; separate explorer source verification is not claimed for vaults.

## Active live verifier

Run pnpm live:verify. It reads the public RPC and does not broadcast transactions or require private keys. A successful run checks:

- chain identity, deployed code, constructor sender/arguments, runtime bytecode, registered vaults and confirmations;
- exact transaction sender, recipient and calldata for the published 43 receipts;
- expected named event arguments, token transfers and per-block balance effects;
- receipt coverage for active kernel events and relevant token transfers;
- customer order escrow, supplier exposure/liability and immediate reservation state against contract storage and token balances;
- the prescribed three-obligation clearing batch, sorted IDs and hash, exact residual deposit/allowance, current participant owner approvals and approval epochs;
- each individual full settlement's inability to start from the recorded prestate;
- before/after vault balances, cash conservation, clearing transfers, gas, and unchanged 120,000-unit restricted customer escrow/order state.

The passing output is retained at evidence/aevum-44005-live-verification-2026-12-09.json; the manifest is deployments/aevum-44005.json. At observed block 5317815, current V3 escrow and kernel token balance are zero, and final vault balances are A 100,000, B 20,000, and C 30,000 units.

The liquidity proof uses A→B 45,000, B→C 25,000 and C→A 15,000 units. Gross is 85,000; residual liquidity and actual batch transfers are 30,000. Direct settlement simulations from each debtor owner revert with LimitExceeded at block 5316158. Three participant approvals cost 283,974 gas; execution costs 192,626; combined approval and execution gas is 476,600. The batch reduces transfer volume by 55,000 units.

## Signed financial and refund verification

Run pnpm evidence:verify to check ten signed enterprise decisions, canonical event bindings, owner signatures, previous-hash links, balanced journal entries and report totals, plus the historical V1 0.010000-tUSD8 refund receipt, transfer, balance effect, order state and zero escrow. Records and signatures are in evidence/live-financial-records.json; the owner approval evidence is in evidence/live-owner-approval.json.

The V1 refund is historical and separate from the active V3 kernel. Its amount was 10,000 base units, exactly 0.010000 tUSD8.

## Test evidence and limits

The current suite passed 32 Foundry tests, including a real Aevum tUSD8 fork test, adversarial clearing, and 256-case fuzz tests. API tests passed 16 cases. Next.js production build and API typecheck passed. Playwright passed workspace tests at widths 320, 390, 768, 1024, and 1440 pixels.

The browser tests currently mock wallet/provider behavior. Neither the contract verifier nor a successful build proves that an ordinary faucet-funded user completed the public browser payment lifecycle. Final Vercel commit alignment and a real wallet browser transaction remain separate checks.
