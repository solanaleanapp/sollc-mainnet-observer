# SOLLC Mainnet Observer

Check which Solana Lean Classic block the public RPC reports as finalized, whether it links to its parent, and how many vote accounts carry stake. The observer runs on Node.js 22 or newer with no third-party dependencies.

## Run it

Open a terminal in the repository root. No install, API key, wallet or funds are required.

The [operator guide](OPERATIONS.md) covers a first run, bounded logs, error handling and clean restarts.

Use the [HTML snapshot example](examples/snapshot-status/) to save a finalized block, its parent link and vote account totals for offline review.

The separate [offline receipt experiment](experiments/x402/README.md) explores x402 settlement and duplicate requests with synthetic data. The observer CLI never processes payments.

```sh
node bin/sollc-observer.mjs --once
```

Omit `--once` to sample every 15 seconds. Press Ctrl+C to stop.

```sh
node bin/sollc-observer.mjs --json
```

For a single machine-readable result, combine `--once --json`. Samples go to standard output, diagnostic messages to standard error. All timestamps use UTC.

## Inspect a specific slot

```sh
node bin/sollc-observer.mjs --slot 351
node bin/sollc-observer.mjs --slot 350 --json
```

`--slot N` takes a positive decimal slot number. It runs once and exits. The command checks the same genesis, parent hash and height rules as the live observer. It omits vote counts because the current vote accounts cannot describe past stake.

On Solana Lean Classic Mainnet, the [block at slot 351](https://solanalean.app/explorer?q=351) names [slot 349](https://solanalean.app/explorer?q=349) as its parent. Their heights are 350 and 349 respectively. This is why subtracting one from a slot can point to a slot with no block.

| JSON field | Meaning |
| --- | --- |
| `type` | `block` if the slot has a block or `skipped` if a checked parent link spans it |
| `slot` | Slot requested on the command line |
| `blockSlot`, `blockHeight`, `blockhash` | Block used for the check |
| `parentSlot`, `parentBlockHeight`, `parentBlockhash` | Parent referenced by that block |
| `utc` | Time of the observation in UTC |

For `--slot 350`, the expected result is `skipped`, with `blockSlot` 351 and `parentSlot` 349. Both a verified block and a verified gap exit with code 0.

The observer searches up to 32 slots from the requested position, bounded by the finalized tip. Empty history, an unavailable parent, a conflicting link or a request beyond the tip exits with code 1. A missing response alone is insufficient to report a skipped slot.

## Plot time between linked blocks

```sh
node bin/sollc-observer.mjs --history 8
node bin/sollc-observer.mjs --slot 350 --history 3
node bin/sollc-observer.mjs --history 3 --slot 350 --json
```

`--history N` follows 1 to 32 parent links, then prints them oldest first. The newest block defaults to the finalized tip. With `--slot`, the same bounded lookup as the single-slot command finds the block at or immediately after the request. A verified link must span any reported gap. At most N + 1 block headers are read, with an early stop at genesis.

History reads wait 450 ms between headers to limit demand on the public RPC. A full 32-link query takes about 15 seconds plus network time. Reading two saved reports with `--compare` has no delay.

For slot 350 the chart ends at 351. The parent is 349, so one slot was skipped.

```text
  Slot  Parent  Block time (UTC)      Skipped  Elapsed
   348     347  2026-12-21T20:54:13Z        0  0s
   349     348  2026-12-21T20:54:13Z        0  0s
   351     349  2026-12-21T20:54:15Z        1  2s ||
```

Each bar represents one second. The chart caps the bars at 20 and always prints the numeric difference. The [RPC block time](https://solana.com/docs/rpc/http/getblock) estimates production time in whole seconds. Two blocks can share a timestamp. A missing timestamp produces `unknown`, while a backward clock produces a negative interval. These estimates cannot measure RPC latency or subsecond performance.

The JSON command emits one `history` event. Its `utc` records when the observer completed the query. Each link includes the two slots, heights, and hashes, along with `skippedSlots`, `blockTimeUtc`, `parentTimeUtc`, and `elapsedSeconds`. Missing times and affected intervals are `null`. The event includes `timeResolutionSeconds`, `requestedSlot`, `requestedLinks`, and `reachedGenesis`.

If a required header is missing or a link fails its checks, the command exits with code 1 and prints no partial chart. The `halt` event on stderr distinguishes `unavailable` history from `inconsistent` evidence. Invalid arguments exit with code 2.

## Compare two saved histories offline

Have two observers seen the same blocks? Start with [two public Mainnet captures](examples/slot-350.jsonl) saved on 22 December 2026 at 16:46:57 UTC. Run this from a Unix shell or Windows Command Prompt.

```sh
node bin/sollc-observer.mjs --compare < examples/slot-350.jsonl
```

In PowerShell, pipe the records to the same command.

```powershell
Get-Content -LiteralPath examples/slot-350.jsonl | node bin/sollc-observer.mjs --compare
```

```text
Reports agree for slots 348 through 351. Shared links: 2. Skipped slots: 1.
```

One capture ends at 351 and the other at 352. Within their shared range both show 348 → 349 → 351. Both show slot 350 inside a checked parent link. Agreement covers only that range.

Use `--compare --json` to get a single machine-readable result. Supply exactly two nonempty UTF-8 lines, each a complete event from `--history N --json`. The CLI reads at most 64 KiB from standard input and performs no network or wallet operations in this mode.

| Result | Exit | Interpretation |
| --- | ---: | --- |
| `agree` | 0 | At least one shared parent link. All overlapping headers and gaps agree. |
| `conflict` | 1 | The first mismatch appears at `slot`. The reason is `blockhash`, `block-height` or `block-vs-gap`. |
| `halt` with `invalid-input` | 2 | At least one event is unusable. Check stderr and capture the report again. |
| `touching` | 3 | Only one matching boundary header. The captures have no shared link. |
| `disjoint` | 3 | There is no shared slot. |

A time estimate can be absent or change even when two reports describe the same block. `timeDifferences` lists such slots on matching ranges. The comparison includes the earliest recorded parent and checks heights, hashes and gaps. The first conflict is reported in increasing slot order. It examines at most 66 header positions even when the exported records cover an enormous gap.

Both examples use the same RPC. Independent readers of one RPC can observe different responses over time, but two matching reports cannot establish consensus or authenticate their source. See the [capture procedure](OPERATIONS.md#compare-histories-from-two-runs) for operational use.

### Using the library

```js
import { readFileSync } from 'node:fs'
import { compareHistories } from './src/observer.mjs'

const lines = readFileSync('examples/slot-350.jsonl', 'utf8').trim().split(/\r?\n/)
const [left, right] = lines.map(line => JSON.parse(line))
console.log(compareHistories(left, right))
```

The function returns a comparison or throws a `TypeError` on invalid input. Its caller handles input byte limits and JSON decoding. The [Lean 4 model](proof/README.md) covers the comparison algorithm on finite maps of validated headers. The JavaScript tests also compare all 14,400 ordered pairs of small example chains against a slot-by-slot implementation.

## What a live sample checks

1. The endpoint at `https://rpc.solanalean.app` must return the expected Mainnet genesis hash.
2. The observer requests the latest finalized slot and reads its block and parent. It follows `parentSlot` because slots can be skipped.
3. The child's previous blockhash must match the parent's blockhash. Block height must increase by one.
4. The observer counts current and delinquent vote accounts and reports how many have positive activated stake.

Expected genesis hash

```text
8v1BASPP7BPrjjbzCxoNKMzoo3JtLK14ErtbWcP8EKoQ
```

## Read a live sample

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
