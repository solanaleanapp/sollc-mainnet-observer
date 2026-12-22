#!/usr/bin/env node
import { blockHistory, compareHistories, historyFailure, inspectSlot, MAX_HISTORY, startObserver } from '../src/observer.mjs'

const args = process.argv.slice(2)
const help = [
  'Usage: sollc-observer [--once] [--json] [--slot N] [--history N]',
  '       sollc-observer --compare [--json] < histories.jsonl',
  'Read finalized Solana Lean Classic Mainnet data every 15 seconds.',
  '  --once      Check once and exit',
  '  --slot N    Inspect a finalized slot and its parent, then exit',
  '  --history N Plot 1 to ' + MAX_HISTORY + ' parent links ending at --slot or the finalized tip',
  '  --compare   Compare two history JSON lines from stdin offline, then exit',
  '  --json      Emit one JSON event per line',
  '  -h, --help  Show this help',
  'Stop with Ctrl+C. This observer does not vote or replay the ledger.'
].join('\n')

function historyTable(event) {
  const width = Math.max(...event.links.map(link => String(link.slot).length), 6)
  const rows = [
    'Observed ' + event.utc + ' | Requested slot ' + event.requestedSlot,
    'Estimated block times in UTC, 1-second resolution. Each bar marks a second, capped at 20.',
    'Slot'.padStart(width) + '  ' + 'Parent'.padStart(width) + '  Block time (UTC)      Skipped  Elapsed'
  ]
  for (const link of event.links) {
    const d = link.elapsedSeconds
    const bar = d == null ? 'unknown' : d < 0 ? d + 's (clock moved back)'
      : d + 's' + (d ? ' ' + '|'.repeat(Math.min(d, 20)) + (d > 20 ? '+' : '') : '')
    rows.push([
      String(link.slot).padStart(width), String(link.parentSlot).padStart(width),
      (link.blockTimeUtc ?? 'unknown').padEnd(20), String(link.skippedSlots).padStart(7), bar
    ].join('  '))
  }
  if (event.links.length < event.requestedLinks) rows.push('History starts at genesis.')
  return rows.join('\n')
}

async function compareInput() {
  if (process.stdin.isTTY) throw Error('Pipe two history JSON lines to --compare.')
  const chunks = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > 65536) throw Error('History input exceeds 64 KiB.')
    chunks.push(chunk)
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  const rows = text.split(/\r?\n/).filter(line => line.trim())
  if (rows.length !== 2) throw Error('Expected exactly two history JSON lines.')
  let pair
  try { pair = rows.map(row => JSON.parse(row)) } catch { throw Error('Invalid history JSON.') }
  return compareHistories(...pair)
}

function comparisonText(event) {
  if (event.status === 'disjoint') return 'No shared slots. The two histories are disjoint.'
  if (event.status === 'conflict') return 'First conflict at slot ' + event.slot + ' (' + event.reason + ').'
  const summary = event.status === 'touching'
    ? 'Only the header at slot ' + event.lo + ' matches. No shared links.'
    : 'Reports agree for slots ' + event.lo + ' through ' + event.hi +
      '. Shared links: ' + event.sharedLinks + '. Skipped slots: ' + event.skippedSlots + '.'
  return event.timeDifferences.length
    ? summary + ' Different time estimates at slots ' + event.timeDifferences.join(', ') + '.'
    : summary
}

function format(event) {
  if (args.includes('--json')) return JSON.stringify(event)
  if (event.type === 'comparison') return comparisonText(event)
  if (event.type === 'history') return historyTable(event)
  if (event.type === 'block' || event.type === 'skipped') {
    return [
      event.utc, ...(event.type === 'skipped' ? ['skipped slot ' + event.slot] : []),
      'block at slot ' + event.blockSlot, 'parent ' + event.parentSlot,
      'height ' + event.parentBlockHeight + ' -> ' + event.blockHeight,
      'parent hash matched ' + event.parentBlockhash
    ].join(' | ')
  }
  if (event.type === 'sample') {
    return [
      event.utc, 'slot ' + event.slot + (event.unchanged ? ' (unchanged)' : ''),
      'parent ' + event.parentSlot, 'height ' + event.blockHeight,
      'votes ' + event.current + ' current, ' + event.delinquent + ' delinquent, ' + event.staked + ' staked',
      'effective stake ' + event.effectiveStakeLamports + ' lamports'
    ].join(' | ')
  }
  return event.utc + ' | ' + event.message + (event.retrySeconds ? ' Retry in ' + event.retrySeconds + 's.' : '')
}

const values = new Map()
const compare = args.includes('--compare')
let valid = !compare || (new Set(args).size === args.length &&
  args.every(arg => ['--compare', '--json', '-h', '--help'].includes(arg)))
for (let i = 0; i < args.length; i++) {
  const flag = args[i]
  if (['--once', '--compare', '--json', '--help', '-h'].includes(flag)) continue
  const value = args[++i]
  if (!['--slot', '--history'].includes(flag) || values.has(flag) ||
      !/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    valid = false
    break
  }
  values.set(flag, Number(value))
}
const slot = values.get('--slot'), count = values.get('--history')
if (!valid || count > MAX_HISTORY) {
  console.error(help)
  process.exitCode = 2
} else if (args.includes('--help') || args.includes('-h')) {
  console.log(help)
} else if (compare) {
  try {
    const result = await compareInput()
    console.log(format(result))
    process.exitCode = result.status === 'agree' ? 0 : result.status === 'conflict' ? 1 : 3
  } catch (error) {
    console.error(format({ type: 'halt', utc: new Date().toISOString(), reason: 'invalid-input', message: error.message }))
    process.exitCode = 2
  }
} else if (count !== undefined) {
  try {
    console.log(format(await blockHistory(count, { slot })))
  } catch (error) {
    const reason = historyFailure(error)
    console.error(format({ type: 'halt', utc: new Date().toISOString(), reason, message: reason + ' | ' + error.message }))
    process.exitCode = 1
  }
} else if (slot !== undefined) {
  try {
    console.log(format(await inspectSlot(slot)))
  } catch (error) {
    console.error(format({ type: 'halt', utc: new Date().toISOString(), message: error.message }))
    process.exitCode = 1
  }
} else {
  const once = args.includes('--once')
  const stop = startObserver(event => {
    if (event.type === 'sample') {
      console.log(format(event))
    } else {
      if (once && event.type === 'retry') {
        event = { type: 'halt', utc: event.utc, message: event.message }
      }
      console.error(format(event))
    }
    if (once || event.type === 'halt') {
      process.exitCode = event.type === 'sample' ? 0 : 1
      close()
    }
  })
  function close() {
    stop()
    process.off('SIGINT', close)
    process.off('SIGTERM', close)
  }
  process.on('SIGINT', close)
  process.on('SIGTERM', close)
}
