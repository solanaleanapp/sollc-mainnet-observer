# Save a finalized block as an HTML page

From the repository root, run this command with Node.js 22 or newer.

```sh
node examples/snapshot-status/snapshot-status.mjs --out sollc-status.html
```

Open `sollc-status.html` in a browser. The page shows what the public RPC reported at the capture time in UTC. It works offline and stays unchanged until you run the command again. No wallet, API key or web server is required.

## What the page checks

The example uses [the observer](../../src/observer.mjs) to check the expected genesis hash, the link to the parent block and the block height. A second read retrieves the estimated block time with one-second resolution. Both reads must agree on the genesis hash, slot, parent slot, height and both block hashes.

Vote account totals describe the RPC response at finalized commitment. They do not establish who operates each account or how many votes landed in this block. The observer requests headers without transaction details, so the page marks the non-vote transaction count as unavailable. These checks use one RPC endpoint and cannot independently verify consensus.

## Refreshing a snapshot

Use a trusted local directory. The command only replaces HTML files with the snapshot format marker. It rejects unrelated files, directories and symbolic links at the target or its immediate parent. It writes a temporary file beside the output and renames it into place. Check the exit code and capture time before sharing a page.

| Result | Exit code | What to expect |
| --- | --- | --- |
| Finalized snapshot | 0 | The page includes block and vote account details. |
| RPC omitted the block time | 0 | The partial page labels the time unavailable. |
| Timestamp request failed | 1 | The partial page keeps verified fields and explains the missing time. |
| RPC or consistency check failed | 1 | An unavailable page replaces the previous snapshot and omits old metrics. |
| File access or write failed | 1 | The old file may remain unchanged. Check the terminal for details. |
| Invalid arguments or extension other than `.html` | 2 | No RPC request or file change occurs. |

## Offline tests

```sh
node --test test/snapshot-status.test.mjs
```
