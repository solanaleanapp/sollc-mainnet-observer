import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as flush} from 'node:timers/promises'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {sample,startObserver,GENESIS,RPC} from '../src/observer.mjs'

const url='https://rpc.solanalean.app'
const genesis='8v1BASPP7BPrjjbzCxoNKMzoo3JtLK14ErtbWcP8EKoQ'
const blockhash='EYcERGrRgQzw2GuVPiwkRGsE75xBdgkZiAnRwENEZqbL'
const parentHash='4DEZshP85w3YCNieuMiJjLLg25eT8m9qenQyCMSTvsAE'
const earlier='Bv4u3z1L6WWsuRDYcD7ExJDW2eWqvMcovULnBy3GygH6'

function observe(t,options={}){
 const calls=[],events=[]
 const replies={
  getGenesisHash:()=>options.chain??genesis,
  getSlot:()=>106,
  getBlock:slot=>({
   106:{blockHeight:91,blockhash:options.head??blockhash,parentSlot:103,previousBlockhash:parentHash},
   103:{blockHeight:options.height??90,blockhash:options.parent??parentHash,parentSlot:102,previousBlockhash:earlier}
  })[slot],
  getVoteAccounts:()=>({current:[{votePubkey:blockhash,activatedStake:10},{votePubkey:parentHash,activatedStake:0}],
                         delinquent:[{votePubkey:earlier,activatedStake:2}]})
 }
 t.mock.timers.enable({apis:['setTimeout','setInterval']})
 t.mock.method(globalThis,'fetch',async (target,init)=>{
  const {method,params=[]}=JSON.parse(init.body)
  calls.push({method,params,target,init,signal:init.signal})
  if(options.pending)return options.pending
  if(calls.length<=options.failures)throw new Error('Temporary outage')
  const result=replies[method]?.(...params)
  if(method==='getVoteAccounts'&&options.duplicate)result.delinquent[0].votePubkey=parentHash
  const text=JSON.stringify({jsonrpc:'2.0',id:1,result})
  return new Response(text.replace('"activatedStake":10','"activatedStake":9007199254740993'))
 })
 const stop=startObserver(event=>events.push(event))
 t.after(()=>{
  stop()
  for(const {method,params,target,init} of calls){
   assert.equal(init.credentials,'omit')
   assert.equal(init.redirect,'error')
   assert.equal(init.method,'POST')
   assert.equal(target,url)
   assert.ok(Object.hasOwn(replies,method),'Unexpected RPC method '+method)
   if(method!=='getGenesisHash')assert.equal(params.at(-1).commitment,'finalized')
   if(method==='getBlock')assert.equal(params[1].transactionDetails,'none')
  }
 })
 return {calls,events,stop,advance:async ms=>{t.mock.timers.tick(ms);await flush()}}
}

test('Follows a finalized parent across skipped slots and polls every 15 seconds',async t=>{
 const {calls,events,stop,advance}=observe(t)
 await flush()
 const sample=events[0]
 assert.equal(sample?.type,'sample')
 assert.equal(RPC,url)
 assert.equal(GENESIS,genesis)
 assert.equal(sample.genesis,genesis)
 assert.equal(sample.staked,2)
 assert.equal(sample.effectiveStakeLamports,'9007199254740995')
 assert.equal(sample.slot,106)
 assert.equal(sample.parentSlot,103)
 assert.equal(sample.blockhash,blockhash)
 assert.equal(sample.parentBlockhash,parentHash)
 assert.equal(sample.blockHeight,91)
 assert.equal(sample.current,2)
 assert.equal(sample.delinquent,1)
 assert.equal(sample.unchanged,false)
 assert.equal(new Date(sample.utc).toISOString(),sample.utc)
 assert.deepEqual(calls.filter(c=>c.method==='getBlock').map(c=>c.params[0]),[106,103])
 await advance(14999)
 assert.equal(events.length,1)
 await advance(1)
 assert.equal(events[1]?.unchanged,true)
 stop()
 const n=calls.length
 await advance(90000)
 assert.equal(calls.length,n)
})

for(const [why,options] of [['genesis',{chain:earlier}],['parent hash',{parent:earlier}],['parent height',{height:89}]]){
 test('Stops on mismatched '+why,async t=>{
  const {events,calls,advance}=observe(t,options)
  await flush()
  assert.equal(events[0]?.type,'halt')
  assert.ok(events[0].message)
  if(options.chain)assert.deepEqual(calls.map(c=>c.method),['getGenesisHash'])
  const n=calls.length
  await advance(120000)
  assert.equal(calls.length,n)
  assert.equal(events.length,1)
 })
}

test('A previously finalized slot cannot change its hash',async t=>{
 const options={}
 const {events,advance}=observe(t,options)
 await flush()
 options.head=earlier
 await advance(15000)
 assert.deepEqual(events.map(e=>e.type),['sample','halt'])
})

test('Backs off after failures and resumes normal polling on recovery',async t=>{
 const {events,advance}=observe(t,{failures:2})
 await flush()
 assert.equal(events[0]?.type,'retry')
 assert.ok(events[0].message)
 await advance(15000)
 await advance(29999)
 assert.deepEqual(events.map(e=>e.type),['retry','retry'])
 await advance(1)
 await advance(15000)
 assert.deepEqual(events.slice(2).map(e=>e.type),['sample','sample'])
})

test('Stopping cancels the in-flight request and ignores late responses',async t=>{
 const {promise,resolve}=Promise.withResolvers()
 const {calls,events,stop,advance}=observe(t,{pending:promise})
 await flush()
 assert.ok(calls.length)
 stop()
 assert.equal(calls[0].signal?.aborted,true)
 resolve(Response.json({jsonrpc:'2.0',id:1,result:genesis}))
 await flush()
 await advance(90000)
 assert.deepEqual(events,[])
})


test('Rejects duplicate vote accounts across the two lists',async t=>{
 const {events}=observe(t,{duplicate:true})
 await flush()
 assert.deepEqual(events.map(e=>e.type),['retry'])
})

test('A one-time sample stops at a genesis mismatch',async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({jsonrpc:'2.0',id:1,result:earlier}))
 await assert.rejects(sample(),/genesis mismatch/i)
})

const bin=fileURLToPath(new URL('../bin/sollc-observer.mjs',import.meta.url))
test('CLI help succeeds and unsupported options are rejected',()=>{
 for(const [arg,expected] of [['--help',0],['-h',0],['--unsupported',2]]){
  const result=spawnSync(process.execPath,[bin,arg],{encoding:'utf8',timeout:5000})
  assert.equal(result.status,expected)
  assert.match(result.stdout+result.stderr,/Usage: sollc-observer/)
 }
})

test('CLI --once --json exits on a mismatch and reports only a halt on stderr',()=>{
 const cli=new URL('../bin/sollc-observer.mjs',import.meta.url)
 const code=`
  globalThis.fetch=async()=>Response.json({jsonrpc:'2.0',id:1,result:'wrong network'})
  process.argv.push('observer','--once','--json')
  await import(${JSON.stringify(cli.href)})
 `
 const result=spawnSync(process.execPath,['--input-type=module','--eval',code],{encoding:'utf8',timeout:5000})
 assert.equal(result.status,1)
 assert.equal(result.stdout,'')
 assert.equal(JSON.parse(result.stderr).type,'halt')
})
