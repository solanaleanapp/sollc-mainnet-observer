#!/usr/bin/env node
import { inspectSlot, startObserver } from '../src/observer.mjs'

const args = process.argv.slice(2)
const help = [
  'Usage: sollc-observer [--once] [--json] [--slot N]',
  'Read finalized Solana Lean Classic Mainnet data every 15 seconds.',
  '  --once      Check once and exit',
  '  --slot N    Inspect a finalized slot and its parent, then exit',
  '  --json      Emit one JSON event per line',
  '  -h, --help  Show this help',
  'Stop with Ctrl+C. This observer does not vote or replay the ledger.'
].join('\n')

function format(event) {
  if (args.includes('--json')) return JSON.stringify(event)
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

const index = args.indexOf('--slot')
const value = index < 0 ? undefined : args[index + 1]
const flags = index < 0 ? args : args.filter((_, i) => i !== index && i !== index + 1)
if (flags.some(arg => !['--once', '--json', '--help', '-h'].includes(arg)) ||
    (index >= 0 && (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))))) {
  console.error(help)
  process.exitCode = 2
} else if (args.includes('--help') || args.includes('-h')) {
  console.log(help)
} else if (index >= 0) {
  try {
    console.log(format(await inspectSlot(Number(value))))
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
