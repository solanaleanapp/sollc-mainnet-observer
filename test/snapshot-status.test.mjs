import test from 'node:test'
import timers from 'node:timers/promises'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { GENESIS, RPC } from '../src/observer.mjs'
import {
  SNAPSHOT_MARKER,
  assertSafeOutputTarget,
  escapeHtml,
  isHtmlPath,
  parseArgs,
  readSnapshot,
  renderStatusHtml,
  runSnapshotStatus,
  writeStatusFile
} from '../examples/snapshot-status/snapshot-status.mjs'

const HEAD_HASH = 'JE9k1zRiw6a3u5CQ6coXAjDF5wdFJusSXn6xxYUPjrcd'
const PARENT_HASH = 'F9443M8HSPhBx423eMce6wKTwPtV3gDz3EJZG4tsnrgP'
const EARLIER_HASH = 'F8aVho2ZJidWgofQeap9RdbJhetRPuepvvpYXpX7WSXE'
const ALT_HASH = '4DEZshP85w3YCNieuMiJjLLg25eT8m9qenQyCMSTvsAE'
const CLI_PATH = fileURLToPath(new URL('../examples/snapshot-status/snapshot-status.mjs', import.meta.url))

function makeTempDir(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'sollc-snapshot-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function mockObserverRpc(t, options = {}) {
  const calls = []
  let getBlockCalls = 0
  t.mock.method(timers, 'setTimeout', async (_ms, _value, { signal }) => signal?.throwIfAborted())
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, RPC)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, 'POST')

    const { method, params = [] } = JSON.parse(init.body)
    calls.push({ method, params })

    if (options.failAtCall && calls.length === options.failAtCall) {
      if (options.status429) return new Response('rate limit body ignored', { status: 429 })
      throw new Error('Synthetic offline network failure')
    }

    if (method === 'getGenesisHash') {
      return Response.json({ jsonrpc: '2.0', id: 1, result: options.genesis ?? GENESIS })
    }
    if (method === 'getSlot') {
      assert.equal(params[0]?.commitment, 'finalized')
      return Response.json({ jsonrpc: '2.0', id: 1, result: options.slot ?? 351 })
    }
    if (method === 'getBlocks') {
      assert.equal(params[2]?.commitment, 'finalized')
      return Response.json({ jsonrpc: '2.0', id: 1, result: options.blocks ?? [options.slot ?? 351] })
    }
    if (method === 'getBlock') {
      getBlockCalls++
      assert.equal(params[1]?.commitment, 'finalized')
      assert.equal(params[1]?.transactionDetails, 'none')
      assert.equal(params[1]?.rewards, false)
      const requested = params[0]
      const headSlot = options.slot ?? 351
      const parentSlot = options.parentSlot ?? 349
      if (requested === headSlot) {
        const useSecondHead = getBlockCalls >= 3 && options.secondHeadHash
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            parentSlot,
            blockHeight: 350,
            blockhash: useSecondHead ? options.secondHeadHash : (options.headHash ?? HEAD_HASH),
            previousBlockhash: PARENT_HASH,
            blockTime: 'blockTime' in options ? options.blockTime : 1797886455
          }
        })
      }
      if (requested === parentSlot) {
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            parentSlot: 348,
            blockHeight: options.parentHeight ?? 349,
            blockhash: options.parentHash ?? PARENT_HASH,
            previousBlockhash: EARLIER_HASH,
            blockTime: 1797886453
          }
        })
      }
      return Response.json({ jsonrpc: '2.0', id: 1, result: null })
    }
    if (method === 'getVoteAccounts') {
      assert.equal(params[0]?.commitment, 'finalized')
      const body = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: {
          current: [
            { votePubkey: HEAD_HASH, activatedStake: 10 },
            { votePubkey: PARENT_HASH, activatedStake: 0 }
          ],
          delinquent: [
            { votePubkey: EARLIER_HASH, activatedStake: 2 }
          ]
        }
      }).replace('"activatedStake":10', '"activatedStake":9007199254740993')
      return new Response(body, { headers: { 'Content-Type': 'application/json' } })
    }
    assert.fail('Unexpected RPC method: ' + method)
  })
  return calls
}

function assertSelfContainedStaticHtml(html) {
  assert.ok(html.startsWith('<!doctype html>\n' + SNAPSHOT_MARKER + '\n'))
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"/)
  assert.doesNotMatch(html, /<script\b/i)
  assert.doesNotMatch(html, /<iframe\b/i)
  assert.doesNotMatch(html, /<form\b/i)
  assert.doesNotMatch(html, /http-equiv="refresh"/i)
  assert.doesNotMatch(html, /https?:\/\//i)
  assert.doesNotMatch(html, /\burl\(/i)
}

test('writes a verified self-contained HTML snapshot with explicit unavailable non-vote count', async t => {
  const dir = makeTempDir(t)
  const outPath = join(dir, 'status.html')
  const calls = mockObserverRpc(t)

  const result = await runSnapshotStatus({ outPath })
  assert.equal(result.exitCode, 0)
  assert.equal(result.snapshot.status, 'ok')
  assert.equal(result.snapshot.slot, 351)
  assert.equal(result.snapshot.parentSlot, 349)
  assert.equal(result.snapshot.skippedSlots, 1)
  assert.equal(result.snapshot.blockTimeUtc, '2026-12-21T20:54:15Z')
  assert.equal(result.snapshot.votes.current, 2)
  assert.equal(result.snapshot.votes.delinquent, 1)
  assert.equal(result.snapshot.votes.staked, 2)
  assert.equal(result.snapshot.votes.effectiveStakeLamports, '9007199254740995')
  assert.equal(result.snapshot.nonVoteTransactions, null)

  const html = fs.readFileSync(outPath, 'utf8')
  assertSelfContainedStaticHtml(html)
  assert.match(html, /Finalized snapshot/)
  assert.match(html, /Snapshot captured \(UTC\)/)
  assert.match(html, /<code>351<\/code>/)
  assert.match(html, /<code>349<\/code>/)
  assert.match(html, /<code>2026-12-21T20:54:15Z<\/code>/)
  assert.match(html, /<code>9007199254740995 lamports<\/code>/)
  assert.match(html, /Non-vote transaction count<\/th><td class="unavailable">Unavailable/)
  assert.match(html, /do not establish how many independent operators/i)
  assert.match(html, /does not report live TPS/i)
  assert.ok(calls.some(c => c.method === 'getGenesisHash'))
  assert.ok(calls.some(c => c.method === 'getVoteAccounts'))
})

test('marks missing blockTime as a partial finalized snapshot without fabricating zero', async t => {
  const dir = makeTempDir(t)
  const outPath = join(dir, 'status.html')
  mockObserverRpc(t, { blockTime: null })

  const result = await runSnapshotStatus({ outPath })
  assert.equal(result.exitCode, 0)
  assert.equal(result.snapshot.status, 'partial')
  assert.equal(result.snapshot.reason, 'missing-block-time')
  assert.equal(result.snapshot.blockTimeUtc, null)

  const html = fs.readFileSync(outPath, 'utf8')
  assertSelfContainedStaticHtml(html)
  assert.match(html, /Partial finalized snapshot/)
  assert.match(html, /Block time \(UTC\)<\/th><td class="unavailable">Unavailable/)
  assert.doesNotMatch(html, /1970-01-01T00:00:00Z/)
})

test('partial read after transient timestamp failure replaces prior stale snapshot and exits non-zero', async t => {
  const dir = makeTempDir(t)
  const outPath = join(dir, 'status.html')

  mockObserverRpc(t, { slot: 351, blockTime: 1797886455 })
  const first = await runSnapshotStatus({ outPath })
  assert.equal(first.exitCode, 0)
  assert.match(fs.readFileSync(outPath, 'utf8'), /2026-12-21T20:54:15Z/)

  // Next run: sample() succeeds on slot 355 (5 RPC calls), then blockHistory(1) hits HTTP 429 on call 6.
  mockObserverRpc(t, { slot: 355, parentSlot: 354, failAtCall: 6, status429: true })
  const second = await runSnapshotStatus({ outPath })
  assert.equal(second.exitCode, 1)
  assert.equal(second.snapshot.status, 'partial')
  assert.equal(second.snapshot.reason, 'timestamp-unavailable')
  assert.equal(second.snapshot.slot, 355)
  assert.equal(second.snapshot.blockTimeUtc, null)

  const html = fs.readFileSync(outPath, 'utf8')
  assertSelfContainedStaticHtml(html)
  assert.match(html, /Partial finalized snapshot/)
  assert.match(html, /<code>355<\/code>/)
  assert.match(html, /HTTP 429/)
  assert.doesNotMatch(html, /rate limit body ignored/)
  assert.doesNotMatch(html, /2026-12-21T20:54:15Z/)
  assert.doesNotMatch(html, /<code>351<\/code>/)
})

for (const [label, opts, expectedReason] of [
  ['genesis mismatch', { genesis: ALT_HASH }, 'inconsistent'],
  ['parent hash mismatch', { parentHash: ALT_HASH }, 'inconsistent'],
  ['parent height mismatch', { parentHeight: 348 }, 'inconsistent'],
  ['RPC outage', { failAtCall: 1 }, 'unavailable'],
  ['cross-call hash disagreement', { secondHeadHash: ALT_HASH }, 'inconsistent'],
  ['invalid block timestamp in history', { blockTime: 1.5 }, 'inconsistent']
]) {
  test('failed refresh (' + label + ') replaces prior valid snapshot so stale data is not shown', async t => {
    const dir = makeTempDir(t)
    const outPath = join(dir, 'status.html')

    mockObserverRpc(t)
    const fresh = await runSnapshotStatus({ outPath })
    assert.equal(fresh.exitCode, 0)
    const initialHtml = fs.readFileSync(outPath, 'utf8')
    assert.match(initialHtml, /<code>351<\/code>/)
    assert.match(initialHtml, new RegExp(HEAD_HASH))

    mockObserverRpc(t, opts)
    const failed = await runSnapshotStatus({
      outPath,
      now: () => '2026-12-23T16:00:00.000Z'
    })
    assert.equal(failed.exitCode, 1)
    assert.equal(failed.snapshot.status, 'unavailable')
    assert.equal(failed.snapshot.reason, expectedReason)
    assert.equal(failed.snapshot.slot, null)
    assert.equal(failed.snapshot.votes, null)

    const replacedHtml = fs.readFileSync(outPath, 'utf8')
    assertSelfContainedStaticHtml(replacedHtml)
    assert.match(replacedHtml, /Snapshot unavailable/)
    assert.match(replacedHtml, /Snapshot attempt \(UTC\)/)
    assert.match(replacedHtml, /<code>2026-12-23T16:00:00\.000Z<\/code>/)
    assert.match(replacedHtml, /stale chain state is not presented as fresh/i)
    assert.doesNotMatch(replacedHtml, /<code>351<\/code>/)
    assert.doesNotMatch(replacedHtml, new RegExp(HEAD_HASH))
    assert.doesNotMatch(replacedHtml, /9007199254740995/)
  })
}

test('allows refreshing a prior unavailable snapshot back to a valid snapshot', async t => {
  const dir = makeTempDir(t)
  const outPath = join(dir, 'status.html')

  mockObserverRpc(t, { failAtCall: 1 })
  const first = await runSnapshotStatus({ outPath })
  assert.equal(first.exitCode, 1)
  assert.match(fs.readFileSync(outPath, 'utf8'), /Snapshot unavailable/)

  mockObserverRpc(t)
  const second = await runSnapshotStatus({ outPath })
  assert.equal(second.exitCode, 0)
  const html = fs.readFileSync(outPath, 'utf8')
  assertSelfContainedStaticHtml(html)
  assert.match(html, /Finalized snapshot/)
  assert.match(html, /<code>351<\/code>/)
})

test('preserves non-.html files, unrelated HTML, directories, and symlinks without making RPC calls', async t => {
  const dir = makeTempDir(t)
  let fetchCalls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls++
    throw new Error('RPC should not be called for rejected targets')
  })

  const readmePath = join(dir, 'README.md')
  fs.writeFileSync(readmePath, '# Keep this README\n', 'utf8')
  await assert.rejects(runSnapshotStatus({ outPath: readmePath }), /\.html/i)
  assert.equal(fs.readFileSync(readmePath, 'utf8'), '# Keep this README\n')

  const unrelatedHtml = join(dir, 'unrelated.html')
  fs.writeFileSync(unrelatedHtml, '<!doctype html>\n<html><body>user page</body></html>\n', 'utf8')
  await assert.rejects(runSnapshotStatus({ outPath: unrelatedHtml }), /not created by snapshot-status/i)
  assert.equal(fs.readFileSync(unrelatedHtml, 'utf8'), '<!doctype html>\n<html><body>user page</body></html>\n')

  const dirTarget = join(dir, 'folder.html')
  fs.mkdirSync(dirTarget)
  await assert.rejects(runSnapshotStatus({ outPath: dirTarget }), /directory/i)
  assert.equal(fs.lstatSync(dirTarget).isDirectory(), true)

  const ownedTarget = join(dir, 'owned.html')
  fs.writeFileSync(ownedTarget, '<!doctype html>\n' + SNAPSHOT_MARKER + '\n<html></html>\n', 'utf8')
  const symlinkTarget = join(dir, 'link.html')
  let createdSymlink = false
  try {
    fs.symlinkSync(ownedTarget, symlinkTarget)
    createdSymlink = true
  } catch (error) {
    if (error?.code !== 'EPERM') throw error
  }
  if (createdSymlink) {
    await assert.rejects(runSnapshotStatus({ outPath: symlinkTarget }), /symbolic link/i)
    assert.equal(fs.lstatSync(symlinkTarget).isSymbolicLink(), true)
    assert.equal(fs.readFileSync(ownedTarget, 'utf8'), '<!doctype html>\n' + SNAPSHOT_MARKER + '\n<html></html>\n')
  }

  const realSub = join(dir, 'real-sub')
  fs.mkdirSync(realSub)
  const linkSub = join(dir, 'link-sub')
  let createdDirSymlink = false
  try {
    fs.symlinkSync(realSub, linkSub, 'dir')
    createdDirSymlink = true
  } catch (error) {
    if (error?.code !== 'EPERM') throw error
  }
  if (createdDirSymlink) {
    await assert.rejects(runSnapshotStatus({ outPath: join(linkSub, 'status.html') }), /symbolic link/i)
    assert.equal(fs.existsSync(join(realSub, 'status.html')), false)
  }

  assert.equal(fetchCalls, 0)
  for (const bad of ['', '.html', '..html', 'README.md', 'page.htm', 'dir/status.html/', 'a\0b.html']) {
    assert.equal(isHtmlPath(bad), false)
    assert.throws(() => assertSafeOutputTarget(bad), /\.html/i)
  }
  assert.equal(isHtmlPath(join(dir, 'fresh.html')), true)
})

test('exclusive temp creation preserves pre-existing temp files and cleans up only files we create', t => {
  const dir = makeTempDir(t)
  const outPath = join(dir, 'status.html')
  const fixedHex = 'aabbccddeeff'
  const secondHex = '112233445566'
  const collidedTmp = join(dir, '.status.html.' + process.pid + '.' + fixedHex + '.tmp')
  fs.writeFileSync(collidedTmp, 'do-not-delete-me', 'utf8')

  let calls = 0
  t.mock.method(crypto, 'randomBytes', () => {
    calls++
    return Buffer.from(calls === 1 ? fixedHex : secondHex, 'hex')
  })

  const html = '<!doctype html>\n' + SNAPSHOT_MARKER + '\n<html><body>ok</body></html>\n'
  writeStatusFile(outPath, html)
  assert.equal(fs.readFileSync(collidedTmp, 'utf8'), 'do-not-delete-me')
  assert.equal(fs.readFileSync(outPath, 'utf8'), html)

  // If every retry collides with a pre-existing temp file, writeStatusFile fails and preserves it.
  crypto.randomBytes.mock.mockImplementation(() => Buffer.from(fixedHex, 'hex'))
  assert.throws(() => writeStatusFile(outPath, html + '<!-- v3 -->\n'), { code: 'EEXIST' })
  assert.equal(fs.readFileSync(collidedTmp, 'utf8'), 'do-not-delete-me')
  assert.equal(fs.readFileSync(outPath, 'utf8'), html)

  // If rename fails after exclusive creation, our temp file is cleaned up and prior output stays intact.
  const renameErr = new Error('Simulated rename failure')
  t.mock.method(fs, 'renameSync', () => { throw renameErr })
  const thirdHex = '778899aabbcc'
  crypto.randomBytes.mock.mockImplementation(() => Buffer.from(thirdHex, 'hex'))
  const createdTmp = join(dir, '.status.html.' + process.pid + '.' + thirdHex + '.tmp')
  assert.throws(() => writeStatusFile(outPath, html + '<!-- v2 -->\n'), /Simulated rename failure/)
  assert.equal(fs.existsSync(createdTmp), false)
  assert.equal(fs.readFileSync(outPath, 'utf8'), html)
  assert.equal(fs.readFileSync(collidedTmp, 'utf8'), 'do-not-delete-me')
})

test('escapes all HTML special characters safely', () => {
  const payload = `<script>alert("x&y'z")</script>`
  assert.equal(
    escapeHtml(payload),
    '&lt;script&gt;alert(&quot;x&amp;y&#39;z&quot;)&lt;/script&gt;'
  )
  const html = renderStatusHtml({
    status: 'unavailable',
    reason: 'inconsistent',
    snapshotUtc: payload,
    genesis: payload,
    verifiedGenesis: false,
    verifiedParentLink: false,
    error: payload,
    slot: null,
    parentSlot: null,
    blockHeight: null,
    skippedSlots: null,
    blockhash: null,
    parentBlockhash: null,
    blockTimeUtc: null,
    blockTimeNote: payload,
    votes: null,
    nonVoteTransactions: null,
    nonVoteTransactionsNote: payload
  })
  assertSelfContainedStaticHtml(html)
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /&lt;script&gt;alert\(&quot;x&amp;y&#39;z&quot;\)&lt;\/script&gt;/)
})

test('CLI help and argument validation reject non-.html paths without touching existing files', t => {
  const dir = makeTempDir(t)
  const outPath = join(dir, 'existing.html')
  const readmePath = join(dir, 'README.md')
  fs.writeFileSync(outPath, 'keep-me', 'utf8')
  fs.writeFileSync(readmePath, 'keep-readme', 'utf8')

  const help = spawnSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8', timeout: 5000 })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /Usage: node examples\/snapshot-status\/snapshot-status\.mjs/)

  for (const args of [
    ['--unknown'],
    ['--out'],
    ['--out', '--help'],
    ['--out', readmePath],
    ['--out', '.html'],
    ['--out', outPath, '--out', outPath]
  ]) {
    const res = spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8', timeout: 5000 })
    assert.equal(res.status, 2)
    assert.equal(res.stdout, '')
    assert.match(res.stderr, /Usage: node examples\/snapshot-status\/snapshot-status\.mjs/)
  }
  assert.equal(fs.readFileSync(outPath, 'utf8'), 'keep-me')
  assert.equal(fs.readFileSync(readmePath, 'utf8'), 'keep-readme')
  assert.deepEqual(parseArgs(['--out', 'a.html']), { valid: true, help: false, outPath: 'a.html' })
  assert.deepEqual(parseArgs(['--out', 'README.md']), { valid: false })
})

test('CLI end-to-end offline replay writes fresh HTML, replaces it on failed read, and preserves unrelated HTML', t => {
  const dir = makeTempDir(t)
  const outPath = join(dir, 'page.html')
  const unrelatedPath = join(dir, 'other.html')
  const preloadPath = join(dir, 'preload-mock.mjs')

  fs.writeFileSync(unrelatedPath, '<!doctype html>\n<html><body>untouched</body></html>\n', 'utf8')
  fs.writeFileSync(preloadPath, `
    import timers from 'node:timers/promises'
    timers.setTimeout = async (_ms, _val, { signal } = {}) => signal?.throwIfAborted()
    const mode = process.env.SNAPSHOT_MOCK_MODE
    globalThis.fetch = async (url, init) => {
      if (url !== ${JSON.stringify(RPC)}) throw new Error('Blocked external URL')
      const { method, params = [] } = JSON.parse(init.body)
      if (mode === 'fail') {
        return Response.json({ jsonrpc: '2.0', id: 1, result: ${JSON.stringify(ALT_HASH)} })
      }
      if (method === 'getGenesisHash') return Response.json({ jsonrpc: '2.0', id: 1, result: ${JSON.stringify(GENESIS)} })
      if (method === 'getSlot') return Response.json({ jsonrpc: '2.0', id: 1, result: 351 })
      if (method === 'getBlocks') return Response.json({ jsonrpc: '2.0', id: 1, result: [351] })
      if (method === 'getBlock') {
        const block = params[0] === 351
          ? { parentSlot: 349, blockHeight: 350, blockhash: ${JSON.stringify(HEAD_HASH)}, previousBlockhash: ${JSON.stringify(PARENT_HASH)}, blockTime: 1797886455 }
          : { parentSlot: 348, blockHeight: 349, blockhash: ${JSON.stringify(PARENT_HASH)}, previousBlockhash: ${JSON.stringify(EARLIER_HASH)}, blockTime: 1797886453 }
        return Response.json({ jsonrpc: '2.0', id: 1, result: block })
      }
      if (method === 'getVoteAccounts') {
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            current: [{ votePubkey: ${JSON.stringify(HEAD_HASH)}, activatedStake: 5 }],
            delinquent: []
          }
        })
      }
      throw new Error('Unexpected method ' + method)
    }
  `, 'utf8')

  const okRun = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(preloadPath).href, CLI_PATH, '--out', outPath],
    { encoding: 'utf8', timeout: 5000, env: { ...process.env, SNAPSHOT_MOCK_MODE: 'ok' } }
  )
  assert.equal(okRun.status, 0, okRun.stderr)
  assert.match(okRun.stdout, /\| ok \| slot 351 \| parent 349 \|/)
  const okHtml = fs.readFileSync(outPath, 'utf8')
  assertSelfContainedStaticHtml(okHtml)
  assert.match(okHtml, /<code>351<\/code>/)

  const failRun = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(preloadPath).href, CLI_PATH, '--out', outPath],
    { encoding: 'utf8', timeout: 5000, env: { ...process.env, SNAPSHOT_MOCK_MODE: 'fail' } }
  )
  assert.equal(failRun.status, 1)
  assert.equal(failRun.stdout, '')
  assert.match(failRun.stderr, /unavailable \(inconsistent\)/)
  const failHtml = fs.readFileSync(outPath, 'utf8')
  assertSelfContainedStaticHtml(failHtml)
  assert.match(failHtml, /Snapshot unavailable/)
  assert.doesNotMatch(failHtml, /<code>351<\/code>/)

  const refusedRun = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(preloadPath).href, CLI_PATH, '--out', unrelatedPath],
    { encoding: 'utf8', timeout: 5000, env: { ...process.env, SNAPSHOT_MOCK_MODE: 'fail' } }
  )
  assert.equal(refusedRun.status, 1)
  assert.equal(refusedRun.stdout, '')
  assert.match(refusedRun.stderr, /not created by snapshot-status/i)
  assert.equal(fs.readFileSync(unrelatedPath, 'utf8'), '<!doctype html>\n<html><body>untouched</body></html>\n')
})

test('readSnapshot aborts cleanly when given a pre-aborted signal without calling fetch', async t => {
  let called = 0
  t.mock.method(globalThis, 'fetch', async () => {
    called++
    throw new Error('Should not be called')
  })
  const snap = await readSnapshot({ signal: AbortSignal.abort() })
  assert.equal(called, 0)
  assert.equal(snap.status, 'unavailable')
  assert.equal(snap.reason, 'unavailable')
  assert.match(snap.error, /cancelled/i)
})
