import timers from 'node:timers/promises'
import { GENESIS, MAX_HISTORY, isHash, isSlot } from './history.mjs'
export { GENESIS, MAX_HISTORY, compareHistories } from './history.mjs'

export const RPC = 'https://rpc.solanalean.app'
export const POLL_MS = 15_000

const finalized = { commitment: 'finalized' }
const blockOptions = {
  ...finalized, transactionDetails: 'none', rewards: false, maxSupportedTransactionVersion: 0
}
const utc = () => new Date().toISOString()
class Mismatch extends Error {}
class Busy extends Error {
  constructor() { super('RPC busy or rate limited (HTTP 429).') }
}

async function read(method, params, signal) {
  signal?.throwIfAborted()
  const timeout = AbortSignal.timeout(10_000)
  const response = await fetch(RPC, {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  })
  if (response.status === 429) throw new Busy()
  if (!response.ok) throw Error('RPC unavailable')
  // Read the original integer token, even above Number.MAX_SAFE_INTEGER.
  const data = JSON.parse(await response.text(), (name, value, context) => {
    if (name !== 'activatedStake') return value
    if (typeof value !== 'number' || !/^\d{1,20}$/.test(context.source)) throw Error('Invalid stake')
    const stake = BigInt(context.source)
    if (stake >= 2n ** 64n) throw Error('Invalid stake')
    return stake
  })
  signal?.throwIfAborted()
  if (data?.jsonrpc !== '2.0' || data.id !== 1 || 'error' in data || data.result == null) {
    throw Error('Invalid RPC response')
  }
  return data.result
}

async function linkedBlock(rpc, slot, { previous, header } = {}) {
  const { parentSlot, blockhash, previousBlockhash, blockHeight, blockTime } =
    header ?? await rpc('getBlock', slot, blockOptions)
  if (!isSlot(parentSlot) || parentSlot >= slot || !isHash(blockhash) ||
      !isHash(previousBlockhash) || !isSlot(blockHeight)) {
    throw new Mismatch('Invalid finalized block header.')
  }
  if (previous?.slot === slot && previous.blockhash !== blockhash) {
    throw new Mismatch('A finalized block hash changed.')
  }
  const parent = await rpc('getBlock', parentSlot, blockOptions)
  if (!isSlot(parent.blockHeight) || parent.blockHeight + 1 !== blockHeight ||
      parent.blockhash !== previousBlockhash || parent.blockhash === blockhash ||
      (previous?.slot === parentSlot && previous.blockhash !== parent.blockhash)) {
    throw new Mismatch('Finalized block and parent do not match.')
  }
  return { parentSlot, blockhash, blockHeight, blockTime, parent }
}

async function anchor(rpc, slot) {
  if (await rpc('getGenesisHash') !== GENESIS) throw new Mismatch('Mainnet genesis mismatch.')
  const tip = await rpc('getSlot', finalized)
  if (!isSlot(tip)) throw new Mismatch('Invalid finalized slot.')
  if (slot === undefined) {
    if (tip === 0) throw Error('No finalized link at the genesis slot.')
    return tip
  }
  if (slot > tip) throw Error('Slot ' + slot + ' is newer than the finalized tip ' + tip + '.')

  // A missing block can also mean incomplete history. Only a checked parent
  // link spanning the requested slot establishes a gap in this RPC's chain.
  const end = Math.min(tip, slot + (MAX_HISTORY - 1))
  const available = await rpc('getBlocks', slot, end, finalized)
  if (!Array.isArray(available) || available.length > end - slot + 1 ||
      available.some((n, i) => !isSlot(n) || n < slot || n > end || (i > 0 && n <= available[i - 1]))) {
    throw new Mismatch('Invalid finalized block list.')
  }
  if (!available.length) throw Error('No finalized block available in slots ' + slot + ' through ' + end + '.')
  return available[0]
}

/** Inspect a historical link without attributing current vote balances to the past. */
export async function inspectSlot(slot, signal) {
  if (!isSlot(slot) || slot === 0) throw RangeError('Expected a positive, safe integer slot.')
  const rpc = (method, ...params) => read(method, params, signal)
  const blockSlot = await anchor(rpc, slot)
  const { parentSlot, blockhash, blockHeight, parent } = await linkedBlock(rpc, blockSlot)
  if (parentSlot >= slot) throw new Mismatch('Block list and parent slot disagree.')
  return {
    type: blockSlot === slot ? 'block' : 'skipped', utc: utc(), genesis: GENESIS,
    slot, blockSlot, parentSlot, blockHeight, parentBlockHeight: parent.blockHeight,
    blockhash, parentBlockhash: parent.blockhash
  }
}

function blockUtc(seconds) {
  if (seconds == null) return null
  if (!Number.isSafeInteger(seconds) || Math.abs(seconds) > 8_640_000_000_000) {
    throw new Mismatch('Invalid block timestamp.')
  }
  return new Date(seconds * 1000).toISOString().replace('.000Z', 'Z')
}

/** Read at most count + 1 headers. A missing parent never establishes a gap. */
export async function blockHistory(count, { slot, signal } = {}) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_HISTORY) {
    throw RangeError('Expected between 1 and ' + MAX_HISTORY + ' links.')
  }
  if (slot !== undefined && (!isSlot(slot) || slot === 0)) {
    throw RangeError('Expected a positive, safe integer slot.')
  }
  // One long walk can use the public gateway's entire burst budget.
  // Allow capacity to refill between headers, including the first parent.
  let readHeader = false
  const rpc = async (method, ...params) => {
    if (method === 'getBlock') {
      if (readHeader) await timers.setTimeout(450, undefined, { signal })
      readHeader = true
    }
    return read(method, params, signal)
  }
  const start = await anchor(rpc, slot)
  const links = []
  const seen = new Set()
  let cursor = start, header
  while (links.length < count && cursor > 0) {
    const { parentSlot, blockhash, blockHeight, blockTime, parent } =
      await linkedBlock(rpc, cursor, { header })
    if (!links.length && slot !== undefined && parentSlot >= slot) {
      throw new Mismatch('Block list and parent slot disagree.')
    }
    seen.add(blockhash)
    if (seen.has(parent.blockhash)) throw new Mismatch('A block hash repeats in the parent chain.')
    const blockTimeUtc = blockUtc(blockTime)
    const parentTimeUtc = blockUtc(parent.blockTime)
    links.push({
      slot: cursor, parentSlot, blockHeight, parentBlockHeight: parent.blockHeight,
      blockhash, parentBlockhash: parent.blockhash, skippedSlots: cursor - parentSlot - 1,
      blockTimeUtc, parentTimeUtc,
      elapsedSeconds: blockTime == null || parent.blockTime == null ? null : blockTime - parent.blockTime
    })
    cursor = parentSlot
    header = parent
  }
  return {
    type: 'history', utc: utc(), genesis: GENESIS, requestedSlot: slot ?? start, requestedLinks: count,
    timeResolutionSeconds: 1, reachedGenesis: cursor === 0, links: links.reverse()
  }
}

/** Classify errors without inferring that unavailable history was skipped. */
export function historyFailure(error) {
  return error instanceof Mismatch ? 'inconsistent' : 'unavailable'
}

/** Check one finalized block against its actual parent, including skipped slots. */
export async function sample(previous, signal) {
  const rpc = (method, ...params) => read(method, params, signal)
  if (await rpc('getGenesisHash') !== GENESIS) throw new Mismatch('Mainnet genesis mismatch.')
  const slot = await rpc('getSlot', finalized)
  if (!isSlot(slot) || slot === 0 || slot < previous?.slot) throw Error('Invalid or stale finalized slot')
  const { parentSlot, blockhash, blockHeight, parent } = await linkedBlock(rpc, slot, { previous })
  const { current, delinquent } = await rpc('getVoteAccounts', { ...finalized, keepUnstakedDelinquents: true })
  if (!Array.isArray(current) || !Array.isArray(delinquent)) throw Error('Invalid vote lists')
  const seen = new Set()
  let staked = 0, total = 0n
  for (const { votePubkey, activatedStake } of [...current, ...delinquent]) {
    if (!isHash(votePubkey) || seen.has(votePubkey) || typeof activatedStake !== 'bigint') {
      throw Error('Invalid vote account')
    }
    seen.add(votePubkey)
    if (activatedStake > 0n) staked++
    total += activatedStake
  }
  return Object.freeze({
    type: 'sample', utc: utc(), genesis: GENESIS, slot, parentSlot, blockHeight,
    blockhash, parentBlockhash: parent.blockhash, unchanged: previous?.slot === slot,
    current: current.length, delinquent: delinquent.length, staked,
    effectiveStakeLamports: String(total)
  })
}

/** Poll immediately and then after each completed check. Return an idempotent stop function. */
export function startObserver(report) {
  const controller = new AbortController()
  const { signal } = controller
  let timer, previous, backoff = POLL_MS
  function stop() {
    clearTimeout(timer)
    controller.abort()
  }
  async function poll() {
    let event, delay = POLL_MS
    try {
      event = await sample(previous, signal)
      previous = event
      backoff = POLL_MS
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof Mismatch) {
        stop()
        report({ type: 'halt', utc: utc(), message: error.message })
        return
      }
      delay = backoff
      backoff = Math.min(backoff * 2, 120_000)
      const message = error instanceof Busy ? error.message : 'RPC data unavailable.'
      event = { type: 'retry', utc: utc(), message, retrySeconds: delay / 1000 }
    }
    if (signal.aborted) return
    report(event)
    if (!signal.aborted) timer = setTimeout(poll, delay)
  }
  poll()
  return stop
}
