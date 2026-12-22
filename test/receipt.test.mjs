import test from 'node:test'
import assert from 'node:assert/strict'
import { sample, cases } from '../experiments/x402/fixtures.mjs'
import { inspect, reserve } from '../experiments/x402/model.mjs'

for (const [name, status, reason, change] of cases) {
  test('offline receipt / ' + name, () => {
    const input = sample()
    change(input)
    const original = structuredClone(input)
    assert.deepEqual(inspect(input), { status, reason })
    const { action, records } = reserve([], input)
    assert.equal(action, status === 'settled' ? 'reserve' : 'stop')
    assert.equal(records.length, Number(status === 'settled'))
    assert.deepEqual(input, original)
  })
}

test('amount comparisons use canonical positive u64 strings', () => {
  for (const amount of ['1', '9007199254740993', '18446744073709551615']) {
    const x = sample()
    x.quote.amount = x.evidence.transfers[0].amount = amount
    assert.equal(inspect(x).status, 'settled')
    x.evidence.transfers[0].amount = '9007199254740992'
    assert.equal(inspect(x).status, 'mismatched')
  }
  for (const bad of [0, false, null, undefined, '0', '-1', '1.0', '+1', '01', '1e2', ' 1', '1\n', '18446744073709551616']) {
    const x = sample()
    x.quote.amount = x.evidence.transfers[0].amount = bad
    assert.equal(inspect(x).status, 'unavailable')
    assert.equal(reserve([], x).action, 'stop')
  }
})

test('first observation uses a half-open window on the service clock', () => {
  for (const now of [100, 119]) assert.equal(inspect({ ...sample(), now }).status, 'settled')
  for (const now of [120, 121]) assert.equal(inspect({ ...sample(), now }).status, 'expired')
  for (const now of [NaN, Infinity, null, -1, 119.5]) {
    assert.equal(inspect({ ...sample(), now }).status, 'unavailable')
  }
})

test('retry during work, after completion and after expiry retains a single reservation', () => {
  const input = sample()
  const first = reserve([], input)
  assert.equal(first.action, 'reserve')
  const retry = reserve(first.records, input)
  assert.equal(retry.action, 'in-progress')
  assert.equal(retry.records, first.records)
  const done = first.records.map(row => ({ ...row, done: true }))
  for (const now of [110, 121]) {
    const cached = reserve(done, { ...input, now, evidence: null })
    assert.equal(cached.action, 'cached')
    assert.equal(cached.records, done)
    assert.equal(cached.records.length, 1)
  }
})

test('one invoice cannot be reused with a different operation, payer, quote or transaction', () => {
  const records = reserve([], sample()).records
  for (const patch of [
    { operation: 'fixture:article-b' }, { payer: 'fixture:reader-b' }, { payTo: 'fixture:payee-b' },
    { amount: '250001' }, { expiresAt: 200 }, { issuedAt: 101 }
  ]) {
    const x = sample()
    Object.assign(x.quote, patch)
    x.binding.operation = x.quote.operation
    assert.equal(reserve(records, x).action, 'conflict')
  }
  const x = sample()
  x.binding.tx = x.evidence.tx = 'fixture:tx-b'
  assert.equal(inspect(x).status, 'settled')
  assert.equal(reserve(records, x).action, 'conflict')
})

test('one transaction cannot reserve a second invoice even with matching transfer fields', () => {
  const records = reserve([], sample()).records
  const x = sample()
  x.quote.invoice = x.binding.invoice = 'fixture:invoice-b'
  assert.equal(inspect(x).status, 'settled')
  const duplicate = reserve(records, x)
  assert.equal(duplicate.action, 'conflict')
  assert.equal(duplicate.records, records)
  x.evidence.tx = x.binding.tx = 'fixture:tx-b'
  const independent = reserve(records, x)
  assert.equal(independent.action, 'reserve')
  assert.equal(independent.records.length, 2)
  assert.equal(records.length, 1)
})

test('pending, unavailable and failed evidence leave no work items behind', () => {
  let records = []
  for (const index of ['processed', 'missing transaction', 'execution error', 'matching transfer']) {
    const x = sample()
    cases.find(([name]) => name === index)[3](x)
    records = reserve(records, x).records
    assert.equal(records.length, Number(index === 'matching transfer'))
  }
})

// This checks the allocation decision only. The Lean model abstracts eligibility.
test('all five-attempt traces over two invoices, two transactions and two outcomes', () => {
  const attempts = []
  for (const invoice of ['fixture:invoice-a', 'fixture:invoice-b']) {
    for (const tx of ['fixture:tx-a', 'fixture:tx-b']) {
      for (const eligible of [true, false]) {
        const x = sample()
        x.quote.invoice = x.binding.invoice = invoice
        x.binding.tx = x.evidence.tx = tx
        if (!eligible) x.evidence.result = 'error'
        attempts.push({ invoice, tx, eligible, x })
      }
    }
  }
  let traces = 0
  function explore(depth, records, invoices, transactions) {
    if (!depth) {
      traces++
      return
    }
    for (const { invoice, tx, eligible, x } of attempts) {
      const fresh = eligible && !invoices.has(invoice) && !transactions.has(tx)
      const { action, records: next } = reserve(records, x)
      assert.equal(action === 'reserve', fresh)
      if (fresh) {
        assert.equal(next.length, invoices.size + 1)
        assert.deepEqual(next.slice(0, -1), records)
        assert.equal(next.at(-1).invoice, invoice)
        assert.equal(next.at(-1).tx, tx)
        explore(depth - 1, next, new Set(invoices).add(invoice), new Set(transactions).add(tx))
      } else {
        assert.equal(next, records)
        explore(depth - 1, next, invoices, transactions)
      }
    }
  }
  explore(5, [], new Set(), new Set())
  assert.equal(traces, 32768)
})
