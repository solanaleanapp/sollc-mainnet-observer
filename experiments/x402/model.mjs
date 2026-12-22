// A small, offline model for synthetic fixtures. No RPC client, ledger writes or HTTP handlers.
const network = 'fixture:lean'
const asset = 'native:SOLLC'
const id = x => typeof x === 'string' && /^fixture:[a-z0-9-]{1,64}$/.test(x)
const time = x => Number.isSafeInteger(x) && x >= 0
const units = x => typeof x === 'string' && /^[1-9][0-9]{0,19}$/.test(x) &&
  BigInt(x) <= 18446744073709551615n
const outcome = (status, reason) => ({ status, reason })

// The quote and operation come from a trusted service record. The binding comes
// from a separately verified settlement record. None can come from a client echo.
function validQuote(q) {
  return q?.genesis === network && q.asset === asset && units(q.amount) &&
    [q.invoice, q.payer, q.payTo, q.operation].every(id) && q.payer !== q.payTo &&
    time(q.issuedAt) && time(q.expiresAt) && q.issuedAt < q.expiresAt
}

export function inspect({ quote: q, binding: b, evidence: e, now }) {
  if (!validQuote(q) || !time(now) || now < q.issuedAt) return outcome('unavailable', 'quote-or-clock')
  if (now >= q.expiresAt) return outcome('expired', 'first-observation-deadline')
  if (![b?.invoice, b?.operation, b?.tx, e?.genesis, e?.tx].every(id))
    return outcome('unavailable', 'missing-reference')
  if (e.genesis !== q.genesis) return outcome('mismatched', 'network')
  if (b.invoice !== q.invoice || b.operation !== q.operation || b.tx !== e.tx)
    return outcome('mismatched', 'binding')
  if (['processed', 'confirmed'].includes(e.commitment)) return outcome('pending', 'await-finality')
  if (e.commitment !== 'finalized' || !time(e.slot) || !['success', 'error'].includes(e.result))
    return outcome('unavailable', 'missing-final-outcome')
  if (e.result === 'error') return outcome('failed', 'execution')
  if (e.complete !== true || !Array.isArray(e.transfers)) return outcome('unavailable', 'trace')
  if (e.transfers.length !== 1) return outcome('mismatched', 'transfer-count')
  const [t] = e.transfers
  if (!id(t?.payer) || !id(t?.payTo) || typeof t.asset !== 'string' || !t.asset || !units(t.amount))
    return outcome('unavailable', 'malformed-transfer')
  for (const field of ['payer', 'payTo', 'asset', 'amount']) {
    if (t[field] !== q[field]) return outcome('mismatched', field)
  }
  return outcome('settled', 'matches-fixture')
}

// Pure sequential model of a service's unique invoice and transaction indexes.
// A reservation is a work item, never evidence that the caller got the resource.
export function reserve(records, input) {
  const { quote: q, binding: b } = input
  const unchanged = action => ({ action, records })
  if (!validQuote(q) || !id(b?.tx) || b.invoice !== q.invoice || b.operation !== q.operation)
    return unchanged('stop')
  const tuple = [q.operation, q.payer, q.payTo, q.genesis, q.asset, q.amount, q.issuedAt, q.expiresAt]
  const match = records.find(row => row.invoice === q.invoice)
  if (match) {
    if (match.tx !== b.tx || !tuple.every((x, i) => x === match.tuple[i])) return unchanged('conflict')
    return unchanged(match.done ? 'cached' : 'in-progress')
  }
  if (records.some(row => row.tx === b.tx)) return unchanged('conflict')
  if (inspect(input).status !== 'settled') return unchanged('stop')
  const row = { invoice: q.invoice, tx: b.tx, tuple, done: false }
  return { action: 'reserve', records: [...records, row] }
}
