import { cases, sample } from './fixtures.mjs'
import { inspect, reserve } from './model.mjs'

console.log('Offline example only. All inputs are synthetic.')
for (const [name, , , change] of cases) {
  const input = sample()
  change(input)
  const { status, reason } = inspect(input)
  console.log(name.padEnd(24), status.padEnd(12), reason)
}

const first = reserve([], sample())
const retry = reserve(first.records, sample())
const finished = first.records.map(record => ({ ...record, done: true }))
const repeated = reserve(finished, sample())
console.log('One invoice, three attempts:', [first, retry, repeated].map(x => x.action).join(' -> '))
console.log('Work items:', repeated.records.length)
