import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {GENESIS, RPC, inspectSlot} from '../src/observer.mjs'

// No live requests. The test slot numbers mirror the 349 -> 351 link.
function fixture(t, options = {}) {
  const calls = []
  const head = 'A'.repeat(44), parent = 'B'.repeat(44)
  const results = {
    getGenesisHash: () => options.genesis ?? GENESIS,
    getSlot: () => options.tip ?? 400,
    getBlocks: () => options.slots ?? [351, 352],
    getBlock: n => n === 351
      ? {parentSlot: options.parentSlot ?? 349, blockHeight: 350, blockhash: head, previousBlockhash: parent}
      : {blockHeight: options.height ?? 349, blockhash: options.hash ?? parent}
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const {method, params} = JSON.parse(init.body)
    assert.equal(url, RPC)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.ok(Object.hasOwn(results, method))
    if (method !== 'getGenesisHash') assert.equal(params.at(-1).commitment, 'finalized')
    if (method === 'getBlock') assert.equal(params[1].transactionDetails, 'none')
    calls.push([method, ...params])
    if (method === 'getBlock' && options.unavailable) {
      return Response.json({jsonrpc: '2.0', id: 1, error: {code: -32007, message: 'Slot skipped or missing'}})
    }
    return Response.json({jsonrpc: '2.0', id: 1, result: results[method](...params)})
  })
  return calls
}

test('Reads the actual parent of a historical block without present-day vote data', async t => {
  const calls = fixture(t)
  const result = await inspectSlot(351)
  assert.equal(result.type, 'block')
  assert.deepEqual([result.slot, result.blockSlot, result.parentSlot], [351, 351, 349])
  assert.deepEqual([result.blockHeight, result.parentBlockHeight], [350, 349])
  assert.equal(result.parentBlockhash, 'B'.repeat(44))
  assert.equal(result.genesis, GENESIS)
  assert.equal('current' in result, false)
  assert.deepEqual(calls.map(c => c[0]), ['getGenesisHash','getSlot','getBlocks','getBlock','getBlock'])
  assert.deepEqual(calls.slice(-2).map(c => c[1]), [351,349])
  assert.deepEqual(calls[2].slice(1,3), [351,382])
})

test('A verified link across the request identifies a skipped slot', async t => {
  const calls = fixture(t, {tip: 351, slots: [351]})
  const result = await inspectSlot(350)
  assert.deepEqual([result.type, result.slot, result.blockSlot, result.parentSlot], ['skipped',350,351,349])
  assert.deepEqual(calls[2].slice(1,3), [350,351])
})

test('Rejects invalid slot arguments before reading the RPC', async t => {
  const calls = fixture(t)
  for (const n of [0, -1, 1.1, NaN, Infinity, 1e18, undefined, '351']) {
    await assert.rejects(inspectSlot(n), RangeError)
  }
  assert.equal(calls.length, 0)
})

test('Stops before fetching blocks on a different network', async t => {
  const calls = fixture(t, {genesis: 'wrong-genesis'})
  await assert.rejects(inspectSlot(351), /genesis mismatch/)
  assert.equal(calls.length, 1)
})

test('Does not classify unfinalized slots as skipped', async t => {
  const calls = fixture(t, {tip: 349})
  await assert.rejects(inspectSlot(350), /newer than the finalized tip/)
  assert.equal(calls.length, 2)
})

for (const [name, options, expected] of [
  ['empty history', {slots: []}, /No finalized block available/],
  ['an ambiguous RPC error', {unavailable: true}, /Invalid RPC response/],
  ['out-of-range blocks', {slots: [351, 382]}, /Invalid finalized block list/],
  ['duplicate blocks', {slots: [351,351]}, /Invalid finalized block list/],
  ['an unordered response', {slots: [352,351]}, /Invalid finalized block list/],
  ['an invalid tip', {tip: -1}, /Invalid finalized slot/],
  ['a conflicting parent', {parentSlot: 350}, /Block list and parent slot disagree/],
  ['a hash mismatch', {hash: 'C'.repeat(44)}, /do not match/],
  ['a height mismatch', {height: 348}, /do not match/]
]) {
  test('Refuses to infer a skipped slot from ' + name, async t => {
    fixture(t, options)
    await assert.rejects(inspectSlot(350), expected)
  })
}

const file = new URL('../bin/sollc-observer.mjs', import.meta.url)
test('CLI rejects missing, repeated, unsafe and non-decimal slot flags', () => {
  for (const args of [['--slot'],['--slot','0'],['--slot','+7'],['--slot','2e3'],
    ['--slot','9007199254740992'],['--slot','1','--slot','2']]) {
    const r = spawnSync(process.execPath, [fileURLToPath(file), ...args], {encoding: 'utf8', timeout: 5000})
    assert.equal(r.status, 2)
    assert.match(r.stderr, /--slot N/)
    assert.equal(r.stdout, '')
  }
})

test('CLI prints a single historical JSON result and exits', () => {
  const code = `
    const answers = ['${GENESIS}', 351, [351], {
      parentSlot:349, blockHeight:350, blockhash:'A'.repeat(44), previousBlockhash:'B'.repeat(44)
    }, {blockHeight:349, blockhash:'B'.repeat(44)}]
    globalThis.fetch = async () => Response.json({jsonrpc:'2.0', id:1, result:answers.shift()})
    process.argv.push('observer','--json','--slot','350')
    await import(${JSON.stringify(file.href)})
  `
  const r = spawnSync(process.execPath, ['--input-type=module', '--eval', code], {encoding:'utf8', timeout:5000})
  assert.equal(r.status, 0)
  assert.equal(r.stderr, '')
  assert.equal(JSON.parse(r.stdout).type, 'skipped')
  assert.equal(JSON.parse(r.stdout).blockSlot, 351)
})
