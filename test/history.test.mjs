import test from 'node:test'
import timers from 'node:timers/promises'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { blockHistory, historyFailure, GENESIS, MAX_HISTORY, RPC } from '../src/observer.mjs'

// History fixture captured from public finalized headers. No wallet or live RPC required.
function chain() {
  return {
    351: {
      blockHeight: 350, parentSlot: 349, blockTime: 1797886455,
      blockhash: 'JE9k1zRiw6a3u5CQ6coXAjDF5wdFJusSXn6xxYUPjrcd',
      previousBlockhash: 'F9443M8HSPhBx423eMce6wKTwPtV3gDz3EJZG4tsnrgP'
    },
    349: {
      blockHeight: 349, parentSlot: 348, blockTime: 1797886453,
      blockhash: 'F9443M8HSPhBx423eMce6wKTwPtV3gDz3EJZG4tsnrgP',
      previousBlockhash: 'F8aVho2ZJidWgofQeap9RdbJhetRPuepvvpYXpX7WSXE'
    },
    348: {
      blockHeight: 348, blockTime: 1797886453,
      blockhash: 'F8aVho2ZJidWgofQeap9RdbJhetRPuepvvpYXpX7WSXE'
    }
  }
}

function serve(t, headers = chain(), { tip = 351, blocks = [351], genesis = GENESIS, abort } = {}) {
  const calls = []
  t.mock.method(timers, 'setTimeout', async (_ms, _value, { signal }) => signal?.throwIfAborted())
  const methods = {
    getGenesisHash: () => genesis, getSlot: () => tip, getBlocks: () => blocks, getBlock: n => headers[n] ?? null
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, RPC)
    assert.equal(init.credentials, 'omit')
    const { method, params } = JSON.parse(init.body)
    assert.ok(Object.hasOwn(methods, method))
    if (method !== 'getGenesisHash') assert.equal(params.at(-1).commitment, 'finalized')
    if (method === 'getBlock') {
      assert.equal(params[1].transactionDetails, 'none')
      assert.equal(params[1].rewards, false)
      if (abort) abort.abort()
    }
    calls.push([method, ...params])
    return Response.json({ jsonrpc: '2.0', id: 1, result: methods[method](...params) })
  })
  return calls
}

test('351 points to 349, and 350 is only counted after checking both headers', async t => {
  const calls = serve(t)
  const event = await blockHistory(2, { slot: 350 })
  assert.equal(event.type, 'history')
  assert.equal(event.genesis, GENESIS)
  assert.equal(event.requestedSlot, 350)
  assert.match(event.utc, /T\d\d:\d\d:\d\d\.\d{3}Z$/)
  assert.equal(event.timeResolutionSeconds, 1)
  assert.equal(event.reachedGenesis, false)
  assert.deepEqual(event.links.map(l => [l.slot,l.parentSlot,l.skippedSlots,l.elapsedSeconds]), [
    [349,348,0,0], [351,349,1,2]
  ])
  assert.equal(event.links[1].parentBlockhash, event.links[0].blockhash)
  assert.equal(event.links[1].parentBlockHeight, event.links[0].blockHeight)
  assert.equal(event.links[1].blockTimeUtc, '2026-12-21T20:54:15Z')
  assert.equal(event.links[1].parentTimeUtc, '2026-12-21T20:54:13Z')
  assert.deepEqual(calls[2], ['getBlocks',350,351,{ commitment:'finalized' }])
  assert.deepEqual(calls.slice(3).map(c => c[1]), [351,349,348])
})

test('a null intermediate timestamp affects both intervals, not the gap evidence', async t => {
  const headers = chain()
  headers[349].blockTime = null
  serve(t, headers)
  const { links } = await blockHistory(2)
  assert.equal(links[0].blockTimeUtc, null)
  assert.equal(links[1].parentTimeUtc, null)
  assert.deepEqual(links.map(l => [l.elapsedSeconds, l.skippedSlots]), [[null,0], [null,1]])
})

test('missing, zero, and decreasing timestamps stay distinguishable', async t => {
  const headers = chain()
  delete headers[348].blockTime
  headers[349].blockTime = 1
  headers[351].blockTime = 0
  serve(t, headers)
  const { links } = await blockHistory(2)
  assert.equal(links[0].elapsedSeconds, null)
  assert.equal(links[1].blockTimeUtc, '1970-01-01T00:00:00Z')
  assert.equal(links[1].elapsedSeconds, -1)
})

test('history stops cleanly at genesis and never queries the parent of slot zero', async t => {
  const headers = chain()
  const calls = serve(t, {
    1: {...headers[351], parentSlot:0, blockHeight:1}, 0: {...headers[349], blockHeight:0}
  }, {tip:1})
  const result = await blockHistory(12)
  assert.equal(result.links.length, 1)
  assert.equal(result.reachedGenesis, true)
  assert.deepEqual(calls.slice(2).map(c => c[1]), [1,0])
})

test('the maximum range reads each header once without vote or transaction requests', async t => {
  const tip = 100, blocks = {}
  const hash = n => 'C'.repeat(35) + n.toString(2).replaceAll('0','A').replaceAll('1','B')
  for (let i = tip; i >= tip - MAX_HISTORY; i--) {
    blocks[i] = {blockhash:hash(i), previousBlockhash:hash(i-1), blockHeight:i, parentSlot:i-1, blockTime:i}
  }
  const calls = serve(t, blocks, {tip})
  const result = await blockHistory(MAX_HISTORY)
  assert.equal(result.links.length, MAX_HISTORY)
  assert.equal(result.links.at(-1).slot, tip)
  assert.equal(calls.length, MAX_HISTORY + 3)
  assert.equal(new Set(calls.slice(2).map(c => c[1])).size, MAX_HISTORY + 1)
  assert.deepEqual(timers.setTimeout.mock.calls.map(c => c.arguments[0]), Array(MAX_HISTORY).fill(450))
})

test('cancelling during the header delay stops before the next RPC read', async t => {
  const controller = new AbortController()
  const calls = serve(t)
  timers.setTimeout.mock.mockImplementationOnce(async (_ms, _value, { signal }) => {
    assert.equal(signal, controller.signal)
    controller.abort()
    signal.throwIfAborted()
  })
  await assert.rejects(blockHistory(2, {signal:controller.signal}), {name:'AbortError'})
  assert.equal(timers.setTimeout.mock.callCount(),1)
  assert.deepEqual(calls.map(c => c[0]),['getGenesisHash','getSlot','getBlock'])
})

test('a busy gateway is reported without using the server response as a message', async t => {
  const calls = serve(t)
  globalThis.fetch.mock.mockImplementationOnce(async () => new Response('ignored', {status:429}))
  await assert.rejects(blockHistory(2), e => historyFailure(e) === 'unavailable' &&
    e.message.includes('HTTP 429') && !e.message.includes('ignored'))
  assert.equal(calls.length,0)
})

test('bad counts, unsafe slots and pre-cancelled requests make no RPC calls', async t => {
  const calls = serve(t)
  for (const n of [-1,0,null,'4',NaN,1.2,MAX_HISTORY+1]) await assert.rejects(blockHistory(n), RangeError)
  for (const slot of [0,null,'5',Number.MAX_SAFE_INTEGER+1]) await assert.rejects(blockHistory(1,{slot}), RangeError)
  await assert.rejects(blockHistory(2, {signal: AbortSignal.abort()}), {name:'AbortError'})
  assert.equal(calls.length, 0)
})

test('cancellation during a walk avoids a second read or a partial chart', async t => {
  const abort = new AbortController()
  const calls = serve(t, chain(), {abort})
  await assert.rejects(blockHistory(2,{signal:abort.signal}), {name:'AbortError'})
  assert.equal(calls.length, 3)
})

for (const [name, change, kind] of [
  ['unavailable parent', h => { delete h[349] }, 'unavailable'],
  ['unavailable grandparent', h => { delete h[348] }, 'unavailable'],
  ['conflicting parent hash', h => { h[349].blockhash = 'D'.repeat(44) }, 'inconsistent'],
  ['incorrect parent height', h => { h[349].blockHeight = 345 }, 'inconsistent'],
  ['parent link points forward', h => { h[349].parentSlot = 351 }, 'inconsistent'],
  ['repeated ancestor', h => { h[348].blockhash = h[349].previousBlockhash = h[351].blockhash }, 'inconsistent'],
  ['non-integer time', h => { h[349].blockTime = 1.5 }, 'inconsistent'],
  ['time outside ISO range', h => { h[351].blockTime = 8640000000001 }, 'inconsistent'],
  ['numeric string time', h => { h[349].blockTime = '0' }, 'inconsistent']
]) test(name + ' never produces a skipped-slot report', async t => {
  const headers = chain()
  change(headers)
  serve(t, headers)
  await assert.rejects(blockHistory(2), e => historyFailure(e) === kind)
})

test('a different genesis stops the history request immediately', async t => {
  const calls = serve(t,chain(),{genesis:'X'.repeat(44)})
  await assert.rejects(blockHistory(2), /genesis mismatch/)
  assert.equal(calls.length,1)
})

test('the block list cannot turn a confirmed parent into a skip', async t => {
  serve(t)
  await assert.rejects(blockHistory(1,{slot:349}), /parent slot disagree/)
})

test('an empty search window is unavailable', async t => {
  const calls = serve(t, chain(), {blocks:[]})
  await assert.rejects(blockHistory(1,{slot:350}), e => historyFailure(e) === 'unavailable')
  assert.equal(calls.length,3)
})

test('a conflicting block list is inconsistent', async t => {
  const calls = serve(t, chain(), {blocks:[351,350]})
  await assert.rejects(blockHistory(1,{slot:350}), e => historyFailure(e) === 'inconsistent')
  assert.equal(calls.length,3)
})

function invoke(args, headers = chain()) {
  const url = new URL('../bin/sollc-observer.mjs', import.meta.url)
  const program = `
    const blocks = ${JSON.stringify(headers)}
    globalThis.fetch = async (_,init) => {
      const {method,params} = JSON.parse(init.body)
      const result = {getGenesisHash:'${GENESIS}',getSlot:351,getBlocks:[351],getBlock:blocks[params[0]]??null}[method]
      return Response.json({jsonrpc:'2.0',id:1,result})
    }
    process.argv.push('observer',...${JSON.stringify(args)})
    await import(${JSON.stringify(url.href)})
  `
  return spawnSync(process.execPath, ['--input-type=module','--eval',program], {encoding:'utf8', timeout:5000})
}

test('a chart uses whole seconds and marks an unavailable interval', () => {
  const h = chain()
  h[348].blockTime = null
  const r = invoke(['--history','2','--slot','350'], h)
  assert.equal(r.status, 0)
  assert.match(r.stdout, /1-second resolution/)
  assert.match(r.stdout, /349 +348 +2026-12-21T20:54:13Z +0 +unknown/)
  assert.match(r.stdout, /351 +349 +2026-12-21T20:54:15Z +1 +2s \|\|/)
  assert.equal(r.stderr,'')
})

test('backward and long intervals are visible and bars stay bounded', () => {
  const h = chain()
  h[349].blockTime += 126
  const r = invoke(['--history','2'], h)
  assert.equal(r.status,0)
  assert.match(r.stdout, /126s \|{20}\+/)
  assert.match(r.stdout, /-124s \(clock moved back\)/)
})

test('history JSON is a single event and existing --slot output keeps its schema', () => {
  const r = invoke(['--slot','350','--history','2','--json','--once'])
  assert.equal(r.status,0)
  assert.equal(r.stdout.trim().split('\n').length,1)
  assert.equal(JSON.parse(r.stdout).links.length,2)
  const slot = JSON.parse(invoke(['--slot','350','--json']).stdout)
  assert.deepEqual(Object.keys(slot).sort(), [
    'blockHeight','blockSlot','blockhash','genesis','parentBlockHeight','parentBlockhash','parentSlot','slot','type','utc'
  ])
})

test('a failed walk only emits a reason on stderr', () => {
  for (const reason of ['inconsistent','unavailable']) {
    const h = chain()
    if (reason === 'inconsistent') h[348].blockHeight = 2
    else delete h[348]
    const r = invoke(['--json','--history','2'],h)
    assert.equal(r.status,1)
    assert.equal(r.stdout,'')
    assert.equal(JSON.parse(r.stderr).reason,reason)
  }
})

test('the CLI rejects malformed, repeated and unbounded history counts', () => {
  for (const args of [['--history'],['--history','33'],['--history','0'],['--history','1.5'],
    ['--history','1','--history','1'],['--slot','350','--history','-1']]) {
    const r = invoke(args)
    assert.equal(r.status,2)
    assert.equal(r.stdout,'')
    assert.match(r.stderr,/--history N/)
  }
})
