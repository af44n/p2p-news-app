// what does autobase 7 host.fork() change, and which key goes into the system cores manifest `linked`
// run with: node docs/host-fork-check.js
// a writes, adds b as an indexer, then a's next node makes apply call host.fork([b]) on the current system core.
// host.fork(indexers, system) is only accepted when system is the current system core, its indexed that far and every
// new indexer is an active writer (autobase lib/apply-state.js validateFork). then autobase makes a new encryption core
// and a new system core, the new system core gets the encryption core in `linked` and the old system core as its
// prologue (lib/fork.js). the old system core is closed after the switch, so its hash isnt compared here
const path = require('path')
const os = require('os')
const fs = require('fs')
const Corestore = require('corestore')
const Autobase = require('autobase')
const b4a = require('b4a')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-fork-check-'))
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }))
const results = []
const closers = []
let finished = false
// if something never resolves node just exits, so a check that stopped early fails instead of passing
process.on('beforeExit', () => { if (!finished) { console.log('NOT ok the check stopped before the end'); process.exitCode = 1 } })
main().then(done, err => { console.error(err); results.push(false); done() })

async function main () {
  console.log(`autobase ${require('autobase/package.json').version}, hypercore ${require('hypercore/package.json').version}`)
  const store_a = new Corestore(path.join(dir, 'a'))
  const a = base(store_a, null)
  await a.ready()
  const store_b = new Corestore(path.join(dir, 'b'))
  const b = base(store_b, a.key)
  await b.ready()
  connect(store_a, store_b)
  closers.push(() => Promise.all([a.close(), b.close()]), () => Promise.all([store_a.close(), store_b.close()]))
  await a.append('x')
  await a.append({ add: hex(b.local.key) })
  await until('b is an indexer', () => b.isIndexer, [a, b])
  await b.append('y')
  await confirm([a, b])
  const old_system = hex(a.system.core.key)
  const old_manifest = a.system.core.manifest
  show('1. before host.fork() the system core has no keys in linked', !old_manifest.linked || old_manifest.linked.length === 0)
  await a.append({ fork: { indexers: [hex(b.local.key)], system: { key: old_system, length: a.indexedLength } } })
  await until('the system core switched', () => hex(a.system.core.key) !== old_system && hex(b.system.core.key) !== old_system, [a, b])
  const manifest = a.system.core.manifest
  const linked = (manifest.linked || []).map(hex)
  const encryption = hex(a._viewStore.getViewByName('_encryption').core.key)
  show('2. after it the new system core has one key in linked', linked.length === 1)
  show('3. that key is the new encryption core, not the old system core', linked[0] === encryption && linked[0] !== old_system)
  show('4. the new system core has a prologue, a hash and a length', !!manifest.prologue && !!manifest.prologue.hash && manifest.prologue.length > 0)
  show('5. only b is an indexer now, without an add or remove', a.system.indexers.length === 1 && b4a.equals(a.system.indexers[0].key, b.local.key))
  finished = true
}

function base (store, key) {
  const b = new Autobase(store, key, { valueEncoding: 'json', open: st => st.get('v', { valueEncoding: 'json' }), apply, ackInterval: 50, ackThreshold: 0 })
  b.on('error', () => {})
  return b
}

async function apply (nodes, view, host) {
  for (const node of nodes) {
    const v = node.value
    if (v === null) continue
    if (v.add) await host.addWriter(b4a.from(v.add, 'hex'), { indexer: true })
    else if (v.fork) await host.fork(v.fork.indexers.map(k => b4a.from(k, 'hex')), { key: b4a.from(v.fork.system.key, 'hex'), length: v.fork.system.length })
    else await view.append(v)
  }
}

function connect (store_a, store_b) {
  const s1 = store_a.replicate(true)
  const s2 = store_b.replicate(false)
  s1.pipe(s2).pipe(s1)
  s1.on('error', () => {})
  s2.on('error', () => {})
  closers.push(() => { s1.destroy(); s2.destroy() })
}

// waits until check() is true, checked again on every update of the bases, with a time cap so it never hangs.
// right after the indexers change autobase swaps `system`, a check that reads it then throws and counts as not yet
function until (label, check, bases, ms = 60000) {
  let timer
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timeout: ' + label)), ms)
    const again = async () => { if (await Promise.resolve().then(check).catch(() => false)) { clearTimeout(timer); for (const x of bases) x.off('update', again); resolve() } }
    for (const x of bases) x.on('update', again)
    again()
  })
}

// like autobases own tests, every indexer acks in turn till the others have it, twice, so the newest blocks get signed
async function confirm (bases) {
  for (let round = 0; round < 2; round++) {
    for (const x of bases) {
      await x.append(null)
      await until('ack seen', () => all_have(bases, x), bases)
    }
  }
}

async function all_have (bases, x) {
  for (const y of bases) {
    const info = await y.system.get(x.local.key)
    if (!info || info.length < x.local.length) return false
  }
  return true
}

function hex (buffer) { return b4a.toString(buffer, 'hex') }

function show (text, ok) {
  results.push(ok)
  console.log(`${ok ? 'ok    ' : 'NOT ok'} ${text}`)
}

async function done () {
  for (const close of closers.reverse()) await Promise.race([Promise.resolve().then(close).catch(() => {}), new Promise(resolve => setTimeout(resolve, 3000))])
  process.exit(results.length && results.every(Boolean) ? 0 : 1)
}
