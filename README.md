# SOLLC Mainnet Observer

Check which Solana Lean Classic block the public RPC reports as finalized, whether it links to its parent, and how many vote accounts carry stake. The observer runs on Node.js 22 or newer with no third-party dependencies.

## Run it

Open a terminal in the repository root. No install, API key, wallet or funds are required.

```sh
node bin/sollc-observer.mjs --once
```

Omit `--once` to sample every 15 seconds. Press Ctrl+C to stop.

```sh
node bin/sollc-observer.mjs --json
```

For a single machine-readable result, combine `--once --json`. Samples go to standard output, diagnostic messages to standard error. All timestamps use UTC.

## What a sample checks

1. The endpoint at `https://rpc.solanalean.app` must return the expected Mainnet genesis hash.
2. The observer requests the latest finalized slot and reads its block and parent. It follows `parentSlot` because slots can be skipped.
3. The child's previous blockhash must match the parent's blockhash. Block height must increase by one.
4. The observer counts current and delinquent vote accounts and reports how many have positive activated stake.

Expected genesis hash

```text
8v1BASPP7BPrjjbzCxoNKMzoo3JtLK14ErtbWcP8EKoQ
```

## Read the result

| Field | Meaning |
| --- | --- |
| `slot`, `parentSlot` | The finalized block's slot and the parent it names |
| `blockhash`, `parentBlockhash` | The two linked block identifiers |
| `current`, `delinquent` | Vote account counts reported by the RPC |
| `staked` | Number of vote accounts with positive active stake |
| `effectiveStakeLamports` | Total activated stake across both groups, encoded as a decimal string |
| `unchanged` | The finalized slot also appeared in the preceding sample |

A vote account can be current with zero activated stake. The number of vote accounts alone cannot establish how many independent operators run the network.

The observer trusts a single RPC for its data. It checks consistency within that view. It cannot independently establish finality, replay the ledger, verify the full Proof of History sequence, or validate detached ML-DSA proofs. It never signs or submits transactions and has no voting rights.

## Test and troubleshoot

```sh
node --test
```

Tests run offline. A successful single check exits with code 0. A failed check exits with code 1. Invalid command-line options return 2. Continuous monitoring backs off on temporary RPC failures and stops on an integrity mismatch.

Compare a sample with [Explorer](https://solanalean.app/explorer) or inspect [vote accounts](https://solanalean.app/network#validators). See the [observer guide](https://solanalean.app/docs#join-validator) for the browser version.

For a bug report, include the Node.js version, the command you ran, the UTC timestamp and the observed slot. Never include wallet keys or other credentials. Contact [contact@solanalean.app](mailto:contact@solanalean.app) for private reports.
