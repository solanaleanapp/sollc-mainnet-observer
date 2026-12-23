import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

test('the documented logger keeps the latest 240 lines and preserves the last halt', () => {
  const guide = readFileSync(new URL('../OPERATIONS.md',import.meta.url),'utf8').replaceAll('\r\n','\n')
  const command = guide.split("node --input-type=module -e '\n")[1].split("\n'\n")[0]
  // Exercise the actual guide example without touching a user's filesystem.
  const bootstrap = `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const writes = new Map()
    fs.mkdtempSync = () => 'session'
    fs.writeFileSync = (name,data) => writes.set(name,data)
    fs.renameSync = (src,dest) => {
      if (!writes.has(src)) throw Error('missing staged log')
      writes.set(dest,writes.get(src))
      writes.delete(src)
    }
    syncBuiltinESMExports()
    process.on('exit', () => console.error(JSON.stringify([...writes.entries()])))
  `
  const rows = Array.from({length:245}, (_,slot) =>
    JSON.stringify(slot === 244 ? {type:'halt', message:'Mismatch'} : {type:'sample',slot}))
  const run = spawnSync(process.execPath, ['--input-type=module','--eval',bootstrap + command], {
    input:rows.join('\n')+'\n', encoding:'utf8', timeout:5000
  })
  assert.equal(run.status,0,run.stderr)
  assert.deepEqual(run.stdout.trim().split(/\r?\n/),rows)
  const writes = JSON.parse(run.stderr.trim().split(/\r?\n/).at(-1))
  assert.deepEqual(writes,[[join('session','observer.jsonl'),rows.slice(-240).join('\n')+'\n']])
})
