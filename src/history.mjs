// Invariants shared by the live reader and offline report comparison.
export const GENESIS = '8v1BASPP7BPrjjbzCxoNKMzoo3JtLK14ErtbWcP8EKoQ'
export const MAX_HISTORY = 32
export const isHash = value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)
export const isSlot = value => Number.isSafeInteger(value) && value >= 0

function invalid() {
  throw new TypeError('Expected a complete SOLLC history event with consistent parent links.')
}

function seconds(value) {
  if (value === null) return null
  if (typeof value !== 'string') invalid()
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || ms % 1000 !== 0 ||
      new Date(ms).toISOString().replace('.000Z', 'Z') !== value) invalid()
  return ms / 1000
}

function headers(event) {
  const links = event?.links
  if (event?.type !== 'history' || event.genesis !== GENESIS ||
      event.timeResolutionSeconds !== 1 || typeof event.utc !== 'string' ||
      !Number.isFinite(Date.parse(event.utc)) || new Date(event.utc).toISOString() !== event.utc ||
      !isSlot(event.requestedLinks) || event.requestedLinks > MAX_HISTORY ||
      !Array.isArray(links) || !links.length || links.length > event.requestedLinks ||
      !isSlot(event.requestedSlot) || event.requestedSlot === 0) invalid()

  const blocks = new Map(), hashes = new Set()
  let last
  function add(slot, hash, height, time) {
    if (!isSlot(slot) || !isHash(hash) || !isSlot(height) || hashes.has(hash)) invalid()
    hashes.add(hash)
    last = { slot, hash, height, time }
    blocks.set(slot, last)
  }
  for (const edge of links) {
    if (!edge || typeof edge !== 'object') invalid()
    const parentTime = seconds(edge.parentTimeUtc), time = seconds(edge.blockTimeUtc)
    const elapsed = time === null || parentTime === null ? null : time - parentTime
    if (!last) add(edge.parentSlot, edge.parentBlockhash, edge.parentBlockHeight, parentTime)
    if (edge.parentSlot !== last.slot || edge.parentBlockhash !== last.hash ||
        edge.parentBlockHeight !== last.height || parentTime !== last.time ||
        !isSlot(edge.slot) || edge.slot <= last.slot || edge.blockHeight !== last.height + 1 ||
        edge.skippedSlots !== edge.slot - last.slot - 1 || edge.elapsedSeconds !== elapsed) invalid()
    add(edge.slot, edge.blockhash, edge.blockHeight, time)
  }
  const lo = links[0].parentSlot
  if (event.reachedGenesis !== (lo === 0) || (lo !== 0 && links.length !== event.requestedLinks) ||
      links.at(-1).parentSlot >= event.requestedSlot || last.slot < event.requestedSlot ||
      last.slot - event.requestedSlot >= MAX_HISTORY) invalid()
  return { lo, hi: last.slot, blocks }
}

/**
 * Compare only what both reports cover. The first parent is an observed header
 * in its own right. An interior slot absent from a checked chain is skipped.
 * This is a consistency check on the supplied records, not proof of finality.
 */
export function compareHistories(left, right) {
  const a = headers(left), b = headers(right)
  const lo = Math.max(a.lo, b.lo), hi = Math.min(a.hi, b.hi)
  const report = { type: 'comparison', genesis: GENESIS }
  if (lo > hi) return { ...report, status: 'disjoint' }

  // Each report has at most 33 headers. Never expand the slot interval.
  const slots = new Set([...a.blocks.keys(), ...b.blocks.keys()])
  const overlap = [...slots].filter(n => lo <= n && n <= hi).sort((x, y) => x - y)
  const timeDifferences = []
  for (const slot of overlap) {
    const x = a.blocks.get(slot), y = b.blocks.get(slot)
    const reason = !x || !y ? 'block-vs-gap' :
      x.hash !== y.hash ? 'blockhash' : x.height !== y.height ? 'block-height' : null
    if (reason) return { ...report, status: 'conflict', lo, hi, slot, reason }
    if (x.time !== y.time) timeDifferences.push(slot)
  }
  const sharedLinks = overlap.length - 1
  return {
    ...report, status: sharedLinks ? 'agree' : 'touching', lo, hi, sharedLinks,
    skippedSlots: hi - lo - sharedLinks, timeDifferences
  }
}
