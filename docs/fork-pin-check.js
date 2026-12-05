// can a pin (dat://<length>.<fork>.<autobase key>.<hash>) tell a new peer which branch is the real one, when an old
// indexer set forks in the past? plain autobase 7, the same story as docs/ff-hijack-check.js
// run with: node docs/fork-pin-check.js
// a is the first device (base key = a's key), we keep a copy of a's storage from when it was alone, a adds b and c,
// b and c remove a. the attacker opens the old copy (a is still the only indexer there), adds its own device f, writes.
// both branches have the same autobase key and the same first entry, after that they differ.
// a pin is taken like packs pin() does, the signed length and the tree hash of the signed view core there:
// pin_before on a while it was alone (before the split), pin_after on b once a is removed (after the split)
const path = require('path')
const os = require('os')
const fs = require('fs')
const Corestore = require('corestore')
const Autobase = require('autobase')
const b4a = require('b4a')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-pin-check-'))
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }))
const results = []
const closers = []
main().then(done, err => { console.error(err); done() })

async function main () {
  console.log(`autobase ${require('autobase/package.json').version}, hypercore ${require('hypercore/package.json').version}`)
  let store_a = new Corestore(path.join(dir, 'a'))
  let a = base(store_a, null)
  await a.ready()
  const key = b4a.from(a.key)
  const a_key = b4a.from(a.local.key)
  await a.append('a0')
  await until('a0 signed', () => a.view.signedLength === 1, [a])
  const pin_before = await pin(a)
  await a.close()
  await store_a.close()
  fs.cpSync(path.join(dir, 'a'), path.join(dir, 'old'), { recursive: true })
  store_a = new Corestore(path.join(dir, 'a'))
  a = base(store_a, key)
  const store_b = new Corestore(path.join(dir, 'b'))
  const b = base(store_b, key)
  const store_c = new Corestore(path.join(dir, 'c'))
  const c = base(store_c, key)
  await Promise.all([a.ready(), b.ready(), c.ready()])
  connect(store_a, store_b); connect(store_a, store_c); connect(store_b, store_c)
  await a.append({ add: hex(b.local.key) })
  await a.append({ add: hex(c.local.key) })
  await until('b and c are indexers', () => b.isIndexer && c.isIndexer, [a, b, c])
  await b.append('b0'); await c.append('c0'); await a.append('a1')
  // b removes a only after it has a1, else the removal can be ordered first and a1 never gets into the view
  await until('b and c have a1', () => b.view.length >= 4 && c.view.length >= 4, [b, c])
  await b.append({ remove: hex(a_key) })
  await until('a removed', async () => { const info = await b.system.get(a_key); return info && info.isRemoved && b.system.indexers.length === 2 && b.view.signedLength === b.view.length && c.view.signedLength === c.view.length }, [a, b, c])
  await b.append('b1'); await c.append('c1')
  await confirm([b, c])
  await until('real view signed', () => b.view.length >= 6 && b.view.signedLength === b.view.length, [b, c])
  const pin_after = await pin(b)
  await a.close()
  await store_a.close()
  // allowBackup is corestore's option for a copied folder
  const store_s = new Corestore(path.join(dir, 'old'), { allowBackup: true })
  const s = base(store_s, key)
  const store_f = new Corestore(path.join(dir, 'f'))
  const f = base(store_f, key)
  await Promise.all([s.ready(), f.ready()])
  connect(store_s, store_f)
  await s.append({ add: hex(f.local.key) })
  await until('f is an indexer on the old copy', () => f.isIndexer, [s, f])
  for (let i = 0; i < 6; i++) { await s.append('fake-s' + i); await f.append('fake-f' + i) }
  await confirm([s, f])
  await until('fake view signed past the pin', () => s.view.signedLength >= pin_after.length && s.view.signedLength === s.view.length, [s, f])
  closers.push(() => Promise.all([b, c, s, f].map(x => x.close())), () => Promise.all([store_b, store_c, store_s, store_f].map(x => x.close())))
  show('1. both branches have the same autobase key, the id in the link', b4a.equals(b.key, s.key) && b4a.equals(b.key, key))
  show('2. each branch has its own signed view core', !b4a.equals(b.view.key, s.view.key))
  show('3. both pins are on fork 0', pin_before.fork === 0 && pin_after.fork === 0)
  show('4. pin_before (made before the split) matches the real branch', await hash_at(c, pin_before.length) === pin_before.hash)
  show('5. pin_before matches the fake branch too, so it cant tell them apart', await hash_at(s, pin_before.length) === pin_before.hash)
  show('6. pin_after (made after the split) matches the real branch, checked on c', await hash_at(c, pin_after.length) === pin_after.hash)
  show('7. pin_after does NOT match the fake branch at that length', await hash_at(s, pin_after.length) !== pin_after.hash)
}

function base (store, key) {
  const b = new Autobase(store, key, { valueEncoding: 'json', open: st => st.get('log', { valueEncoding: 'json' }), apply, ackInterval: 50, ackThreshold: 0 })
  b.on('error', () => {})
  return b
}

async function apply (nodes, view, host) {
  for (const node of nodes) {
    if (node.value === null) continue
    if (node.value.add) await host.addWriter(b4a.from(node.value.add, 'hex'), { indexer: true })
    else if (node.value.remove) await host.removeWriter(b4a.from(node.value.remove, 'hex'))
    else await view.append(node.value)
  }
}

// like packs pin(), what the indexers signed right now, its fork and the tree hash there
async function pin (b) {
  const length = b.view.signedLength
  return { length, fork: b.view.core.state.fork, hash: hex(await b.view.treeHash(length)) }
}

async function hash_at (b, length) { return hex(await b.view.treeHash(length)) }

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
