#!/usr/bin/env node
import crypto from 'node:crypto'
import fs from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GENESIS, blockHistory, historyFailure, sample } from '../../src/observer.mjs'

export const DEFAULT_OUT = 'sollc-status.html'
export const SNAPSHOT_MARKER = '<!-- sollc-mainnet-observer:snapshot-status:v1 -->'
const MARKER_PREFIX = '<!doctype html>\n' + SNAPSHOT_MARKER + '\n'

const NON_VOTE_NOTE =
  'Unavailable: the published observer API reads block headers with transactionDetails: "none", so non-vote transactions cannot be derived accurately.'

const USAGE = [
  'Usage: node examples/snapshot-status/snapshot-status.mjs [--out FILE.html]',
  'Read one finalized Solana Lean Classic Mainnet snapshot using the observer API',
  'and write a self-contained static HTML status page.',
  '  --out FILE.html  Output .html path (default: ' + DEFAULT_OUT + ')',
  '  -h, --help       Show this help',
  'Only new .html files or existing snapshots carrying our format marker are written.',
  'On failed reads, an owned output file is replaced with an unavailable status page',
  'so stale chain state is not shown as fresh.'
].join('\n')

export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function isHtmlPath(outPath) {
  if (typeof outPath !== 'string' || !outPath || outPath.includes('\0') || /[/\\]$/.test(outPath)) {
    return false
  }
  const name = basename(outPath)
  if (!name.toLowerCase().endsWith('.html')) return false
  const stem = name.slice(0, -5)
  return stem.length > 0 && !/^\.+$/.test(stem)
}

function hasSnapshotMarker(filePath) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
  const fd = fs.openSync(filePath, flags)
  try {
    const buf = Buffer.alloc(128)
    const n = fs.readSync(fd, buf, 0, buf.length, 0)
    const head = buf.subarray(0, n).toString('utf8').replaceAll('\r\n', '\n')
    return head.startsWith(MARKER_PREFIX)
  } finally {
    fs.closeSync(fd)
  }
}

export function assertSafeOutputTarget(outPath) {
  if (!isHtmlPath(outPath)) {
    throw new Error('Output path must end with .html.')
  }
  const dir = dirname(outPath)
  let dirStat = null
  try {
    dirStat = fs.lstatSync(dir)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (dirStat) {
    if (dirStat.isSymbolicLink()) {
      throw new Error('Refusing to write through a symbolic link directory.')
    }
    if (!dirStat.isDirectory()) {
      throw new Error('Output parent path is not a directory.')
    }
  }
  let stat = null
  try {
    stat = fs.lstatSync(outPath)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (!stat) return
  if (stat.isSymbolicLink()) {
    throw new Error('Refusing to overwrite a symbolic link.')
  }
  if (stat.isDirectory()) {
    throw new Error('Refusing to overwrite a directory.')
  }
  if (!stat.isFile()) {
    throw new Error('Refusing to overwrite a non-regular file.')
  }
  if (!hasSnapshotMarker(outPath)) {
    throw new Error('Refusing to overwrite an existing HTML file not created by snapshot-status.')
  }
}

function safeErrorMessage(error, kind) {
  if (kind === 'inconsistent') {
    const text = typeof error?.message === 'string'
      ? error.message.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160)
      : ''
    return text || 'Finalized chain consistency check failed.'
  }
  if (error?.name === 'AbortError') return 'Snapshot request was cancelled.'
  if (error?.name === 'TimeoutError') return 'RPC request timed out.'
  if (typeof error?.message === 'string' && error.message.includes('HTTP 429')) {
    return 'RPC busy or rate limited (HTTP 429).'
  }
  return 'Finalized RPC data unavailable.'
}

function failedSnapshot(snapshotUtc, reason, message) {
  return Object.freeze({
    status: 'unavailable',
    reason,
    snapshotUtc,
    genesis: GENESIS,
    verifiedGenesis: false,
    verifiedParentLink: false,
    error: message,
    slot: null,
    parentSlot: null,
    blockHeight: null,
    skippedSlots: null,
    blockhash: null,
    parentBlockhash: null,
    blockTimeUtc: null,
    blockTimeNote: 'Unavailable: no verified finalized snapshot was obtained.',
    votes: null,
    nonVoteTransactions: null,
    nonVoteTransactionsNote: NON_VOTE_NOTE
  })
}

/**
 * Capture one finalized snapshot using the published observer API.
 * Reuses observer.mjs genesis, finalized parent-link, and vote checks,
 * then queries the same block via blockHistory(1) for the UTC block time.
 */
export async function readSnapshot({ signal, now = () => new Date().toISOString() } = {}) {
  let current
  try {
    current = await sample(undefined, signal)
  } catch (error) {
    const reason = historyFailure(error)
    return failedSnapshot(now(), reason, safeErrorMessage(error, reason))
  }

  let blockTimeUtc = null
  let blockTimeNote = null
  let status = 'ok'
  let partialReason = null

  try {
    const history = await blockHistory(1, { slot: current.slot, signal })
    const link = history?.links?.[0]
    const consistent =
      history?.type === 'history' &&
      history.genesis === current.genesis &&
      history.links.length === 1 &&
      link?.slot === current.slot &&
      link.parentSlot === current.parentSlot &&
      link.blockHeight === current.blockHeight &&
      link.blockhash === current.blockhash &&
      link.parentBlockhash === current.parentBlockhash

    if (!consistent) {
      return failedSnapshot(
        now(),
        'inconsistent',
        'Finalized snapshot and block history disagreed.'
      )
    }

    if (link.blockTimeUtc === null) {
      status = 'partial'
      partialReason = 'missing-block-time'
      blockTimeNote = 'Unavailable: RPC omitted blockTime for this finalized block.'
    } else {
      blockTimeUtc = link.blockTimeUtc
    }
  } catch (error) {
    const reason = historyFailure(error)
    if (reason === 'inconsistent') {
      return failedSnapshot(now(), reason, safeErrorMessage(error, reason))
    }
    status = 'partial'
    partialReason = 'timestamp-unavailable'
    blockTimeNote = 'Unavailable: block timestamp lookup failed (' + safeErrorMessage(error, reason) + ').'
  }

  return Object.freeze({
    status,
    reason: partialReason,
    snapshotUtc: current.utc,
    genesis: current.genesis,
    verifiedGenesis: true,
    verifiedParentLink: true,
    error: null,
    slot: current.slot,
    parentSlot: current.parentSlot,
    blockHeight: current.blockHeight,
    skippedSlots: current.slot - current.parentSlot - 1,
    blockhash: current.blockhash,
    parentBlockhash: current.parentBlockhash,
    blockTimeUtc,
    blockTimeNote,
    votes: Object.freeze({
      current: current.current,
      delinquent: current.delinquent,
      staked: current.staked,
      effectiveStakeLamports: current.effectiveStakeLamports
    }),
    nonVoteTransactions: null,
    nonVoteTransactionsNote: NON_VOTE_NOTE
  })
}

function row(label, value, { code = false, muted = false, note = null } = {}) {
  const rendered = code
    ? '<code>' + escapeHtml(value) + '</code>'
    : escapeHtml(value)
  const cls = muted ? ' class="unavailable"' : ''
  const extra = note ? '<div class="note">' + escapeHtml(note) + '</div>' : ''
  return '<tr><th scope="row">' + escapeHtml(label) + '</th><td' + cls + '>' + rendered + extra + '</td></tr>'
}

export function renderStatusHtml(snapshot) {
  const unavailable = snapshot.status === 'unavailable'
  const partial = snapshot.status === 'partial'
  const badgeText = unavailable
    ? 'Snapshot unavailable'
    : partial
      ? 'Partial finalized snapshot'
      : 'Finalized snapshot'
  const badgeClass = unavailable ? 'badge-fail' : partial ? 'badge-warn' : 'badge-ok'
  const timeLabel = unavailable ? 'Snapshot attempt (UTC)' : 'Snapshot captured (UTC)'

  const bannerNote = unavailable
    ? 'No verified finalized snapshot was obtained (' + snapshot.reason + ': ' + snapshot.error +
      '). Any previous snapshot output was replaced so stale chain state is not presented as fresh.'
    : partial
      ? 'Genesis, finalized parent link, and vote accounts passed checks, but one or more fields are unavailable and marked explicitly below.'
      : 'Genesis, finalized parent link, and vote accounts passed single-RPC consistency checks. Fields not provided by the observer API remain marked unavailable.'

  const blockRows = unavailable
    ? [
        row('Slot', 'Unavailable', { muted: true }),
        row('Parent slot', 'Unavailable', { muted: true }),
        row('Skipped slots in link', 'Unavailable', { muted: true }),
        row('Block height', 'Unavailable', { muted: true }),
        row('Block time (UTC)', 'Unavailable', { muted: true, note: snapshot.blockTimeNote }),
        row('Blockhash', 'Unavailable', { muted: true }),
        row('Parent blockhash', 'Unavailable', { muted: true })
      ]
    : [
        row('Slot', snapshot.slot, { code: true }),
        row('Parent slot', snapshot.parentSlot, { code: true }),
        row('Skipped slots in link', snapshot.skippedSlots, { code: true }),
        row('Block height', snapshot.blockHeight, { code: true }),
        snapshot.blockTimeUtc === null
          ? row('Block time (UTC)', 'Unavailable', { muted: true, note: snapshot.blockTimeNote })
          : row('Block time (UTC)', snapshot.blockTimeUtc, {
              code: true,
              note: 'Estimated production time in whole seconds (1-second resolution).'
            }),
        row('Blockhash', snapshot.blockhash, { code: true }),
        row('Parent blockhash', snapshot.parentBlockhash, { code: true })
      ]

  const voteRows = snapshot.votes === null
    ? [
        row('Current vote accounts', 'Unavailable', { muted: true }),
        row('Delinquent vote accounts', 'Unavailable', { muted: true }),
        row('Staked vote accounts', 'Unavailable', { muted: true }),
        row('Effective activated stake', 'Unavailable', { muted: true })
      ]
    : [
        row('Current vote accounts', snapshot.votes.current, { code: true }),
        row('Delinquent vote accounts', snapshot.votes.delinquent, { code: true }),
        row('Staked vote accounts', snapshot.votes.staked, {
          code: true,
          note: 'Vote accounts with activatedStake > 0.'
        }),
        row('Effective activated stake', snapshot.votes.effectiveStakeLamports + ' lamports', { code: true })
      ]

  const checkRows = [
    row(timeLabel, snapshot.snapshotUtc, { code: true }),
    row('Expected genesis', snapshot.genesis, { code: true }),
    row('Genesis check', snapshot.verifiedGenesis ? 'Verified' : 'Not verified', {
      muted: !snapshot.verifiedGenesis
    }),
    row('Parent link check', snapshot.verifiedParentLink ? 'Verified (hash and height + 1)' : 'Not verified', {
      muted: !snapshot.verifiedParentLink
    })
  ]

  const txRows = [
    row('Non-vote transaction count', 'Unavailable', {
      muted: true,
      note: snapshot.nonVoteTransactionsNote
    })
  ]

  return [
    '<!doctype html>',
    SNAPSHOT_MARKER,
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">',
    '<title>SOLLC Finalized Block Snapshot</title>',
    '<style>',
    ':root { color-scheme: light dark; }',
    'body { font-family: system-ui, -apple-system, sans-serif; margin: 2rem auto; max-width: 52rem; padding: 0 1rem; line-height: 1.5; }',
    'header { border-bottom: 1px solid #8884; padding-bottom: 1rem; margin-bottom: 1.5rem; }',
    'h1 { font-size: 1.5rem; margin: 0 0 0.5rem 0; }',
    'h2 { font-size: 1.1rem; margin: 1.5rem 0 0.5rem 0; }',
    '.badge { display: inline-block; padding: 0.2rem 0.6rem; border-radius: 0.25rem; font-weight: 600; font-size: 0.9rem; }',
    '.badge-ok { background: #166534; color: #ffffff; }',
    '.badge-warn { background: #92400e; color: #ffffff; }',
    '.badge-fail { background: #991b1b; color: #ffffff; }',
    '.summary { margin: 0.75rem 0 0 0; }',
    'table { width: 100%; border-collapse: collapse; margin-top: 0.5rem; }',
    'th, td { text-align: left; vertical-align: top; padding: 0.45rem 0.6rem; border-bottom: 1px solid #8883; }',
    'th { width: 15rem; font-weight: 600; }',
    'code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }',
    '.unavailable { font-style: italic; opacity: 0.85; }',
    '.note { font-size: 0.85rem; font-style: normal; opacity: 0.8; margin-top: 0.2rem; }',
    'footer { margin-top: 2rem; padding-top: 1rem; border-top: 1px solid #8884; font-size: 0.85rem; opacity: 0.85; }',
    '</style>',
    '</head>',
    '<body>',
    '<header>',
    '<h1>SOLLC Finalized Block Snapshot</h1>',
    '<span class="badge ' + badgeClass + '">' + escapeHtml(badgeText) + '</span>',
    '<p class="summary">' + escapeHtml(bannerNote) + '</p>',
    '</header>',
    '<main>',
    '<section>',
    '<h2>Snapshot and Chain Checks</h2>',
    '<table><tbody>' + checkRows.join('') + '</tbody></table>',
    '</section>',
    '<section>',
    '<h2>Finalized Block</h2>',
    '<table><tbody>' + blockRows.join('') + '</tbody></table>',
    '</section>',
    '<section>',
    '<h2>Vote Accounts (Finalized Snapshot)</h2>',
    '<table><tbody>' + voteRows.join('') + '</tbody></table>',
    '<p class="note">Vote account counts come from finalized RPC vote accounts. They are not per-block vote transaction counts and do not establish how many independent operators run the network.</p>',
    '</section>',
    '<section>',
    '<h2>Transactions</h2>',
    '<table><tbody>' + txRows.join('') + '</tbody></table>',
    '</section>',
    '</main>',
    '<footer>',
    '<p>Read-only static HTML generated locally with sollc-mainnet-observer. This page makes no browser network calls, uses no external resources, holds no keys or credentials, does not report live TPS or decentralized operator counts, and reflects a single RPC view rather than independent consensus verification.</p>',
    '</footer>',
    '</body>',
    '</html>',
    ''
  ].join('\n')
}

export function writeStatusFile(outPath, html) {
  assertSafeOutputTarget(outPath)
  const dir = dirname(outPath)
  fs.mkdirSync(dir, { recursive: true })

  let fd = null
  let tempPath = null
  let createdTemp = false

  for (let attempt = 0; attempt < 5; attempt++) {
    const suffix = crypto.randomBytes(6).toString('hex')
    const candidate = join(dir, '.' + basename(outPath) + '.' + process.pid + '.' + suffix + '.tmp')
    try {
      fd = fs.openSync(candidate, 'wx', 0o644)
      tempPath = candidate
      createdTemp = true
      break
    } catch (error) {
      if (error?.code === 'EEXIST' && attempt < 4) continue
      throw error
    }
  }

  try {
    fs.writeFileSync(fd, html, { encoding: 'utf8' })
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = null
    fs.renameSync(tempPath, outPath)
    createdTemp = false
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch {}
    }
    if (createdTemp && tempPath) {
      try { fs.unlinkSync(tempPath) } catch {}
    }
  }
}

export function parseArgs(argv) {
  let outPath = DEFAULT_OUT
  let seenOut = false
  let help = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      help = true
    } else if (arg === '--out') {
      const value = argv[++i]
      if (seenOut || !value || value.startsWith('-') || !isHtmlPath(value)) {
        return { valid: false }
      }
      seenOut = true
      outPath = value
    } else {
      return { valid: false }
    }
  }
  return { valid: true, help, outPath }
}

export async function runSnapshotStatus({ outPath = DEFAULT_OUT, signal, now } = {}) {
  assertSafeOutputTarget(outPath)
  const snapshot = await readSnapshot({ signal, now })
  const html = renderStatusHtml(snapshot)
  writeStatusFile(outPath, html)
  const exitCode =
    snapshot.status === 'unavailable' || snapshot.reason === 'timestamp-unavailable' ? 1 : 0
  return { snapshot, html, outPath, exitCode }
}

function sameFile(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b)
  } catch {
    return resolve(a) === resolve(b)
  }
}

if (process.argv[1] && sameFile(process.argv[1], fileURLToPath(import.meta.url))) {
  const parsed = parseArgs(process.argv.slice(2))
  if (!parsed.valid) {
    console.error(USAGE)
    process.exitCode = 2
  } else if (parsed.help) {
    console.log(USAGE)
  } else {
    try {
      const { snapshot, outPath, exitCode } = await runSnapshotStatus({ outPath: parsed.outPath })
      if (snapshot.status === 'unavailable') {
        console.error(
          snapshot.snapshotUtc + ' | unavailable (' + snapshot.reason + ') | ' +
          snapshot.error + ' | wrote ' + outPath
        )
      } else if (snapshot.reason === 'timestamp-unavailable') {
        console.error(
          snapshot.snapshotUtc + ' | partial | slot ' + snapshot.slot +
          ' | ' + snapshot.blockTimeNote + ' | wrote ' + outPath
        )
      } else {
        console.log(
          snapshot.snapshotUtc + ' | ' + snapshot.status + ' | slot ' + snapshot.slot +
          ' | parent ' + snapshot.parentSlot + ' | wrote ' + outPath
        )
      }
      process.exitCode = exitCode
    } catch (error) {
      console.error('Refused or failed to write status HTML: ' + (error?.message ?? 'write error'))
      process.exitCode = 1
    }
  }
}
