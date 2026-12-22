# Running the SOLLC Mainnet Observer

The observer checks the consistency of the finalized view reported by one RPC endpoint. It runs without a wallet, voting key, stake or funds. It cannot establish consensus independently.

## Start from a release

Use Node.js 22 or newer. In a terminal with Git installed, start from the [v0.3.0 release](https://github.com/solanaleanapp/sollc-mainnet-observer/releases/tag/v0.3.0).

```sh
git clone --depth 1 --branch v0.3.0 https://github.com/solanaleanapp/sollc-mainnet-observer.git
cd sollc-mainnet-observer
node --version
node --test
```

The tests use offline fixtures. A successful run reports zero failures. Stop here if a test fails and keep the test name and error for a report.

## Check a known link

```sh
node bin/sollc-observer.mjs --slot 351 --json
node bin/sollc-observer.mjs --slot 350 --json
node bin/sollc-observer.mjs --history 3 --slot 350
node bin/sollc-observer.mjs --once --json
```

The first query should return a block with `parentSlot` 349. The second should report `skipped` because that same checked link spans slot 350. The chart shows the two-second difference between the estimated production times of 349 and 351. A missing block by itself cannot establish a skip.

The last command checks the current finalized tip and current vote accounts. For a current vote count, look at `current`. For the number of accounts with positive activated stake, look at `staked`. Neither count tells you the number of independent operators.

## Monitor and respond

```sh
node bin/sollc-observer.mjs --json
```

The first poll starts immediately. After a successful poll, the next begins 15 seconds later. Each line is one event. Successful samples go to stdout and diagnostics go to stderr. Times use UTC.

| What you see | What to do |
| --- | --- |
| `sample` with `unchanged: true` | The same finalized slot and hash appeared twice. Keep observing. If it repeats, record the slot and the first and last UTC times. A single RPC cannot tell you whether the entire network stopped. |
| `retry` with `retrySeconds: 15` | Leave the process running. It will wait 15, 30, 60, then up to 120 seconds between failed polls. A successful poll resets the delay. |
| `halt` with `Mainnet genesis mismatch.` | Stop relying on this sample. Confirm the release and expected genesis in the [README](README.md). |
| `halt` with `Finalized block and parent do not match.` | Record both slots, both block heights and the hashes if available. Check the same slot again with `--slot` and preserve any disagreement. |
| `history` query with `reason: unavailable` on stderr | Try a smaller or more recent range. A missing historical parent is insufficient evidence of a skipped slot. |
| `history` query with `reason: inconsistent` on stderr | Keep the original query and UTC time. Review the data before relying on it. The tool withholds the incomplete chart. |

A completed check exits with code 0. A failed single check or a halted live monitor exits with code 1. Invalid arguments exit with code 2. The `--once`, `--slot` and `--history` commands do not retry.

## Keep a bounded log

For a monitoring session on macOS or Linux, run the following command in the foreground. It shows each event immediately and writes the last 240 lines to a new temporary directory. After each event it replaces the log with the updated window. It never reuses a previous session's folder.

```sh
node bin/sollc-observer.mjs --json 2>&1 | node --input-type=module -e '
  import { createInterface } from "node:readline"
  import { mkdtempSync, renameSync, writeFileSync } from "node:fs"
  import { tmpdir } from "node:os"
  import { join } from "node:path"
  const folder = mkdtempSync(join(tmpdir(), "sollc-"))
  const file = join(folder, "observer.jsonl")
  console.error("Writing", file)
  const lines = []
  process.on("SIGINT", () => {})
  for await (const row of createInterface({ input: process.stdin })) {
    console.log(row)
    lines.push(row)
    if (lines.length > 240) lines.shift()
    writeFileSync(file + ".tmp", lines.join("\n") + "\n", { mode: 0o600, flush: true })
    renameSync(file + ".tmp", file)
  }
'
```

The log combines stdout and stderr. The shell may report the logger's exit code. Use the last event to check for a halt, or run the observer directly when you need its exact exit code. The operating system can clear temporary storage. Save any evidence you need and remove old session logs when finished.

## Stop, restart and report

Press Ctrl+C on the foreground monitor. It cancels any pending request and clears the timer. After maintenance, run `--once --json` again, then start the live command. The first new sample has no prior sample for comparison. Use `--history` or `--slot` to inspect a specific interval.

For a report, include the release tag, Node.js version, exact command, UTC time, affected slots and relevant event lines. Include the observed block hashes when available. Share only the relevant excerpt and leave out private keys, credentials, account details and unrelated logs. Send private reports to [contact@solanalean.app](mailto:contact@solanalean.app).
