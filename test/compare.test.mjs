import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {compareHistories, GENESIS, MAX_HISTORY} from '../src/observer.mjs'

const utc = '2026-12-22T12:00:00.000Z'
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
function history(slots, base = 1, times = []) {
  const blocks = slots.map((slot, i) => ({
    slot, hash: alphabet[slot % alphabet.length].repeat(44), height: base + i,
    time: times[i] === undefined ? 1000 : times[i]
  }))
  const stamp = t => t === null ? null : new Date(t * 1000).toISOString().replace('.000Z','Z')
  const links = blocks.slice(1).map((b,i) => {
    const p = blocks[i]
    return {
      slot: b.slot, parentSlot: p.slot, blockHeight: b.height, parentBlockHeight: p.height,
      blockhash: b.hash, parentBlockhash: p.hash, skippedSlots: b.slot - p.slot - 1,
      blockTimeUtc: stamp(b.time), parentTimeUtc: stamp(p.time),
      elapsedSeconds: p.time === null || b.time === null ? null : b.time - p.time
    }
  })
  return {
    type: 'history', genesis: GENESIS, timeResolutionSeconds: 1, utc, requestedLinks: links.length,
    reachedGenesis: slots[0] === 0, requestedSlot: slots.at(-1), links
  }
}

function compare(a,b) {
  const before = structuredClone([a,b])
  const result = compareHistories(a,b)
  assert.deepEqual(result,compareHistories(b,a))
  assert.deepEqual([a,b],before)
  return result
}

test('compare just the common window, counting its first parent exactly once', () => {
  const a=history([347,348,349,351],347)
  const b=history([348,349,351,352],348)
  a.requestedSlot=350
  assert.deepEqual(compare(a,b),{
    type:'comparison',genesis:GENESIS,status:'agree',lo:348,hi:351,sharedLinks:2,
    skippedSlots:1,timeDifferences:[]
  })
})

test('the same block at the boundary is insufficient evidence of a shared link', () => {
  const a=history([10,11],10)
  const b=history([11,14],11)
  assert.equal(compare(a,b).status,'touching')
  assert.equal(compare(a,b).sharedLinks,0)
  assert.equal(compare(a,history([15,16])).status,'disjoint')
  b.links[0].parentBlockhash = 'z'.repeat(44)
  assert.equal(compare(a,b).reason,'blockhash')
})

test('a reported block inside a gap is the first disagreement even with later mismatched hashes', () => {
  const a=history([347,349,350,351])
  const b=history([347,349,351])
  b.links[1].blockhash='Y'.repeat(44)
  const clash=compare(a,b)
  assert.equal(clash.status,'conflict')
  assert.equal(clash.reason,'block-vs-gap')
  assert.equal(clash.slot,350)
})

test('identical slots with conflicting first parent heights disagree at the first slot', () => {
  const result=compare(history([8,11],5),history([8,11],6))
  assert.equal(result.reason,'block-height')
  assert.equal(result.slot,8)
})

test('time estimates can be missing or run backwards without changing block identity', () => {
  const a=history([10,11,12],10,[1000,1001,1000])
  const b=history([10,11,12],10,[null,1001,1002])
  const result=compare(a,b)
  assert.equal(result.status,'agree')
  assert.deepEqual(result.timeDifferences,[10,12])
})

test('genesis and a full window work even if a single link spans a very large gap', () => {
  const row=history([0,1],0)
  row.requestedLinks=MAX_HISTORY
  assert.equal(compare(row,row).sharedLinks,1)
  const full=history(Array.from({length:MAX_HISTORY+1},(_,i)=>100+i))
  assert.equal(compare(full,full).sharedLinks,MAX_HISTORY)
  const big=history([1,Number.MAX_SAFE_INTEGER])
  assert.equal(compare(big,big).skippedSlots,Number.MAX_SAFE_INTEGER-2)
})

test('invalid or truncated records are never called independent evidence of a conflict', () => {
  const edits = [
    a=>{a.type='sample'}, a=>{a.genesis='other'}, a=>{a.utc='yesterday'},
    a=>{a.requestedSlot=33}, a=>{a.requestedSlot=30}, a=>{a.requestedLinks++},
    a=>{a.timeResolutionSeconds=0}, a=>{a.reachedGenesis=true},
    a=>{a.links=[]}, a=>{a.links.reverse()}, a=>{a.links[0]=null},
    a=>{a.links[1].parentSlot--}, a=>{a.links[0].parentBlockHeight++},
    a=>{a.links[1].parentBlockhash='Z'.repeat(44)}, a=>{a.links[1].blockHeight++},
    a=>{a.links[0].parentBlockhash=a.links[1].blockhash},
    a=>{a.links[1].blockhash='!'}, a=>{a.links[1].skippedSlots++},
    a=>{a.links[1].elapsedSeconds=null}, a=>{a.links[1].blockTimeUtc='invalid'},
    a=>{a.links[1].parentTimeUtc=null; a.links[1].elapsedSeconds=null}
  ]
  const row=history([29,30,32])
  for(const edit of edits) {
    const a=structuredClone(row)
    edit(a)
    assert.throws(()=>compareHistories(a,row),TypeError,String(edit))
    assert.throws(()=>compareHistories(row,a),TypeError,String(edit))
  }
  const far=history([1,50])
  far.requestedSlot=18
  assert.throws(()=>compareHistories(far,row),TypeError)
  assert.throws(()=>compareHistories(null,row),TypeError)
})

// The small reference expands every slot, unlike the production header scan.
// 120 nontrivial subsets of seven slots give 14,400 ordered comparisons.
test('all ordered pairs of seven-slot chains agree with a slot-by-slot reference', () => {
  const chains=[]
  for(let mask=0;mask<128;mask++) {
    const slots=Array.from({length:7},(_,i)=>i+10).filter((_,i)=>mask & (1<<i))
    if(slots.length>1)chains.push({slots,event:history(slots,slots[0])})
  }
  assert.equal(chains.length,120)
  const counts={disjoint:0,conflict:0,touching:0,agree:0}
  for(const a of chains)for(const b of chains) {
    const lo=Math.max(a.slots[0],b.slots[0]),hi=Math.min(a.slots.at(-1),b.slots.at(-1))
    let reason,slot,gaps=0
    for(let i=lo;i<=hi;i++) {
      const ai=a.slots.indexOf(i),bi=b.slots.indexOf(i)
      if(ai===-1 && bi===-1){gaps++;continue}
      if(ai===-1 || bi===-1)reason='block-vs-gap'
      else if(ai+a.slots[0]!==bi+b.slots[0])reason='block-height'
      if(reason){slot=i;break}
    }
    const want=lo>hi?'disjoint':reason?'conflict':hi===lo?'touching':'agree'
    const r=compareHistories(a.event,b.event)
    counts[want]++
    assert.equal(r.status,want)
    if(reason){assert.equal(r.slot,slot);assert.equal(r.reason,reason)}
    if(want==='agree'||want==='touching') {
      assert.equal(r.skippedSlots,gaps)
      assert.equal(r.sharedLinks,hi-lo-gaps)
    }
  }
  assert(Object.values(counts).every(n=>n>0))
})

function cli(args,input) {
  const path=fileURLToPath(new URL('../bin/sollc-observer.mjs',import.meta.url))
  return spawnSync(process.execPath,[path,'--compare',...args],{input,encoding:'utf8',timeout:5000})
}
const pair=(a,b)=>[a,b].map(v=>JSON.stringify(v)).join('\r\n')

test('the recorded Mainnet exports agree across the observed gap at 350', () => {
  const input=readFileSync(new URL('../examples/slot-350.jsonl',import.meta.url),'utf8')
  const pair=input.trim().split(/\r?\n/).map(s=>JSON.parse(s))
  assert.deepEqual(pair.map(row=>row.requestedSlot),[350,352])
  assert.deepEqual(pair.map(row=>row.links.map(x=>x.slot)),[[348,349,351],[349,351,352]])
  const expected={
    type:'comparison',genesis:GENESIS,status:'agree',lo:348,hi:351,sharedLinks:2,
    skippedSlots:1,timeDifferences:[]
  }
  assert.deepEqual(compare(...pair),expected)
  const r=cli(['--json'],input)
  assert.equal(r.status,0,r.stderr)
  assert.deepEqual(JSON.parse(r.stdout),expected)
  assert.equal(r.stderr,'')
})

test('one conflicting boundary is a conflict even without common parent links', () => {
  const a=history([4,10],4)
  const b=history([10,20],6)
  const result=compare(a,b)
  assert.deepEqual(result,{
    type:'comparison',genesis:GENESIS,status:'conflict',lo:10,hi:10,slot:10,reason:'block-height'
  })
})

test('a requested gap permits exactly 31 intervening positions in the forward search', () => {
  const a=history([6,38],5)
  a.requestedSlot=7
  assert.equal(compare(a,a).skippedSlots,31)
  const b=history([6,39],5)
  b.requestedSlot=7
  assert.throws(()=>compareHistories(a,b),TypeError)
})

test('both maximum-length inputs fit together, including the full 64 KiB allowance', () => {
  const left=history(Array.from({length:33},(_,i)=>1000000+i))
  const right=history(Array.from({length:33},(_,i)=>1000000+i))
  const body=pair(left,right)
  assert(Buffer.byteLength(body,'utf8')<65536)
  const full=body.padEnd(65536)
  const r=cli(['--json'],full)
  assert.equal(r.status,0,r.stderr)
  assert.equal(JSON.parse(r.stdout).sharedLinks,32)
  const excess=cli(['--json'],full+' ')
  assert.equal(excess.status,2)
  assert.equal(excess.stdout,'')
  assert.equal(JSON.parse(excess.stderr).reason,'invalid-input')
})

test('clock differences are reported in slot order and confined to shared headers', () => {
  const left=history([8,9,11,12],8,[98,100,101,102])
  const right=history([9,11,12,13],9,[null,102,102,88])
  const r=compare(left,right)
  assert.deepEqual(r.timeDifferences,[9,11])
  assert.equal(r.status,'agree')
  const single=compare(left,history([12,13],11,[null,8]))
  assert.equal(single.status,'touching')
  assert.deepEqual(single.timeDifferences,[12])
})

test('offline CLI accepts a piped pair, UTF-8 BOM and CRLF and emits one comparison', () => {
  const a=history([10,12],10),b=history([10,12,13],10)
  const input='\ufeff'+pair(a,b)+'\r\n'
  const r=cli(['--json'],input)
  assert.equal(r.status,0,r.stderr)
  assert.deepEqual(JSON.parse(r.stdout),compareHistories(a,b))
  assert.match(cli([],input).stdout,/Shared links: 1. Skipped slots: 1/)
})

test('comparison CLI differentiates conflict, misuse and insufficient overlap', () => {
  const a=history([10,12],10)
  const clash=cli([],pair(a,history([10,11,12],10)))
  assert.equal(clash.status,1)
  assert.match(clash.stdout,/slot 11 \(block-vs-gap\)/)
  for(const b of [history([12,13],11),history([13,14],12)]) {
    assert.equal(cli([],pair(a,b)).status,3)
  }
  for(const bad of ['',JSON.stringify(a),pair(a,a)+'\n{}',pair({},a),'bad json\n{}',
      'x'.repeat(65537),Buffer.from([0xff])]) {
    const r=cli(['--json'],bad)
    assert.equal(r.status,2)
    assert.equal(r.stdout,'')
    assert.equal(JSON.parse(r.stderr).reason,'invalid-input')
  }
  for(const flags of [['--slot','1'],['--history','2'],['--once'],['--compare']]) {
    assert.equal(cli(flags,pair(a,a)).status,2)
  }
})
