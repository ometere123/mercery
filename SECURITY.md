# MERCERY security notes

## Trust boundaries

The CommerceKernel is the financial authority. The API, database, worker runtime, browser, callbacks, and coordinator suggestions are untrusted. Vaults hold business balances and expose only owner deposits/withdrawals subject to reserve floor and kernel-authorized payouts. The kernel has no upgrade or arbitrary-call path.

## Controls implemented

- Aevum chain ID, canonical token address, token metadata, exact amounts, and contract address are part of terms and evidence.
- Orders are unique by caller-supplied purchase identity and quote uniqueness; recipient and allocations are immutable after funding.
- Escrow releases are tied to a delivered order and explicit payer acceptance. Expiry refunds remaining principal and cannot be claimed twice.
- Supplier purchases require a registered debtor actor, a registered creditor, due date, credit cap, pending-exposure reservation, and creditor acceptance.
- Operators receive a business-scoped grant with epoch, expiry, per-purchase cap and exposure cap. Revocation increments the epoch; owners retain rights for existing obligations.
- Clearing derives participants and net positions from stored obligations, requires every participant owner’s batch approval, checks free cash, and performs all vault transfers in one non-reentrant transaction.
- Solidity uses checked arithmetic, bounded batch length, canonical `abi.encode` hashes, pull-style bounded token transfers, and state changes that revert with a failed token transfer.
- Worker input is capped at 2 MB/10,000 rows, parsed deterministically, HTML-escaped, and stored as private artifact metadata in D1. CSV exports must treat user text as data.
- The login path uses a single-use, expiring, address/chain-bound message and recovered ECDSA signer. Session secrets are Worker secrets, not public variables.

## Known limits

The current release does not claim EIP-3009/EIP-2612 support because the live token’s signed-authorization behavior was not required for the direct allowance path. Relay is not enabled. Contract signatures for quotes are represented by on-chain owner-created quote terms in this release. There is no subjective arbitration, collateral, PQ signature claim, mainnet support, or regulatory conclusion.

Report security issues privately to the project owner before public disclosure. Do not include private keys, seed phrases, session secrets, customer files, or unredacted logs in issues or evidence.

