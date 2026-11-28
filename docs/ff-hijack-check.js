// can someone with an old copy of the first device make a new peer believe a history that never happened? plain autobase 7
// run with: node docs/ff-hijack-check.js
// a is the first device, so the base key is its key. we keep a copy of a's storage from when it was alone (like an old
// backup or a sold laptop). then a adds b and c, everyone writes, b and c remove a and a is gone.
// the attacker opens the old copy, there a is still the only indexer, so it adds its own device f and writes its own stuff.
// then new peers join. b and c keep a's core open the whole time, like honest devices that still replicate it
// v1 / v2 only talk to the attacker (with and without fast forward), v3 only to b and c
// v4 talks to the attacker and then to b, v5 only to b and c after that, then b's copy goes away by itself
// v6 talks to the attacker and then to b and c, v7 only to b and c, v8 only to b and c once the frozen copies are gone

const path = require('path')
const os = require('os')
const fs = require('fs')
const Corestore = require('corestore')
const Autobase = require('autobase')
const Core = require('hypercore/lib/core.js')
const b4a = require('b4a')

const results = []
const events = []
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-hijack-check-'))
// which store a copy belongs to, to see where hypercore found a conflict
const owners = new Map()
const frozen = new Map()
const told = []
watch_conflicts()
watch_jumps()
const log = console.log
console.log = (...args) => { if (String(args[0]).startsWith('[hypercore]')) events.push(args.join(' ')); else log(...args) }
main().then(on_done, on_error)

async function main () {
  log(`autobase ${require('autobase/package.json').version}, hypercore ${require('hypercore/package.json').version}`)
  const store_a = make_store('a')
  let a = make_base('a', store_a, null)
  await a.ready()
  const key = b4a.from(a.key)
  const a_key = b4a.from(a.local.key)
  await a.append('a0')
  await wait_for(() => a.view.signedLength === 1, [a])
  await a.close()
  await store_a.close()
  fs.cpSync(path.join(dir, 'a'), path.join(dir, 'old'), { recursive: true })
  const store_a2 = make_store('a')
  a = make_base('a', store_a2, key)
  await a.ready()
  const store_b = make_store('b')
  const b = make_base('b', store_b, key)
  const store_c = make_store('c')
  const c = make_base('c', store_c, key)
  await b.ready()
  await c.ready()
  const honest_links = [connect(store_a2, store_b), connect(store_a2, store_c), connect(store_b, store_c)]
  await a.append({ add: hex(b.local.key) })
  await a.append({ add: hex(c.local.key) })
  await wait_for(() => b.isIndexer && c.isIndexer, [a, b, c])
  await b.append('b0')
  await c.append('c0')
  await a.append('a1')
  await b.append({ remove: hex(a_key) })
  await wait_for(() => removed(b, a_key, c), [b, c, a], true, 600)
  await b.append('b1')
  await c.append('c1')
  await wait_for(() => b.view.length >= 6 && b.view.signedLength === b.view.length, [b, c], true)
  const honest = await values(b.view)
  log(`real view on b and c: ${JSON.stringify(honest)}, indexers b and c`)
  await a.close()
  await store_a2.close()
  // the attacker opens the old copy. allowBackup is corestore's option for a restored folder
  const store_s = make_store('s', 'old', { allowBackup: true })
  const s = make_base('s', store_s, key)
  const store_f = make_store('f')
  const f = make_base('f', store_f, key)
  await s.ready()
  await f.ready()
  const evil_links = [connect(store_s, store_f)]
  show('0. the base key is the key of a, so a is the first indexer', b4a.equals(key, a_key))
  show('1. on the old copy a is still the only indexer and can write', s.writable && s.system.indexers.length === 1)
  await s.append({ add: hex(f.local.key) })
  await wait_for(() => f.isIndexer, [s, f])
  for (let i = 0; i < 15; i++) {
    await s.append('fake-s' + i)
    await f.append('fake-f' + i)
  }
  await wait_for(() => s.view.length >= 31 && s.view.signedLength === s.view.length && f.view.signedLength === f.view.length, [s, f], true)
  const fake = await values(s.view)
  log(`attacker view: ${fake.length} entries, all signed by a and f`)
  const sides = { fake, honest, attacker: [store_s, store_f], fake_system: b4a.from(s.core.key) }
  const held = { b: store_b.get({ key: a_key }), c: store_c.get({ key: a_key }) }
  await held.b.ready()
  await held.c.ready()
  const v1 = await join('v1', true, [store_s, store_f], [], sides, key)
  show(`2. v1 only talks to the attacker: starts empty ${v1.started_empty}, told to jump to the fake system core ${v1.told_fake}, ends with the fake view ${v1.is_fake}`, v1.started_empty && v1.told_fake && v1.is_fake)
  const v2 = await join('v2', false, [store_s, store_f], [], sides, key)
  show(`3. v2 the same with fastForward false, ends with the fake view ${v2.is_fake}`, v2.is_fake)
  const v3 = await join('v3', true, [store_b, store_c], [], sides, key)
  show(`4. control, v3 only talks to b and c: ends with the real view ${v3.is_honest}`, v3.is_honest)
  show(`5. control, nobody saw both sides yet, b's and c's copy of a's core frozen ${is_frozen(held.b)} / ${is_frozen(held.c)}`, !is_frozen(held.b) && !is_frozen(held.c))
  const v4 = await join('v4', true, [store_s, store_f], [store_b], sides, key)
  show(`6. v4 talks to the attacker and then to b: keeps the fake view ${v4.is_fake}`, v4.is_fake)
  show(`7. after that b's copy of a's core is frozen ${is_frozen(held.b)}, c's (c only talks to b) frozen ${is_frozen(held.c)}`, is_frozen(held.b) && !is_frozen(held.c))
  const v5 = await join('v5', true, [store_b, store_c], [], sides, key)
  show(`8. v5 only talks to b and c: still gets the real view through c ${v5.is_honest}`, v5.is_honest)
  const gone_b = await until(() => frozen.get('b').closed)
  const live_b = store_b.get({ key: a_key })
  await live_b.ready()
  show(`9. without a restart, once nobody used it for a bit b's frozen copy got closed ${gone_b}, the copy that opens now is frozen ${is_frozen(live_b)}`, gone_b && !is_frozen(live_b))
  await live_b.close()
  frozen.clear()
  const v6 = await join('v6', true, [store_s, store_f], [store_b, store_c], sides, key)
  const fb = frozen.get('b')
  const fc = frozen.get('c')
  show(`10. v6 talks to the attacker and then to b and c: fake view ${v6.is_fake}, b's and c's copy frozen ${!!fb} / ${!!fc}`, v6.is_fake && !!fb && !!fc && !fb.closed && !fc.closed)
  const v7 = await join('v7', true, [store_b, store_c], [], sides, key)
  show(`11. v7 only talks to b and c while both copies are frozen: gets nothing ${v7.view.length === 0}`, v7.view.length === 0)
  show('12. b and c keep their own view', same(await values(b.view), honest) && same(await values(c.view), honest))
  const gone = await until(() => fb.closed && fc.closed)
  const live = { b: store_b.get({ key: a_key }), c: store_c.get({ key: a_key }) }
  await live.b.ready()
  await live.c.ready()
  show(`13. once nobody used them for a bit both frozen copies got closed ${gone}, the ones that open now are frozen ${is_frozen(live.b)} / ${is_frozen(live.c)}`, gone && !is_frozen(live.b) && !is_frozen(live.c))
  await live.b.close()
  await live.c.close()
  const v8 = await join('v8', true, [store_b, store_c], [], sides, key)
  show(`14. v8 only talks to b and c after that: gets the real view ${v8.is_honest}`, v8.is_honest)
  console.log(`errors / warnings: ${events.length ? [...new Set(events)].join(' | ') : 'none'}`)
  for (const link of [...honest_links, ...evil_links]) destroy(link)
  await held.b.close().catch(() => {})
  await held.c.close().catch(() => {})
  for (const base of [b, c, s, f]) await base.close().catch(() => {})
  for (const store of [store_b, store_c, store_s, store_f]) await store.close().catch(() => {})
}

// a new peer talks to `first`, waits, then also to `later`
async function join (name, fast, first, later, sides, key) {
  const store = make_store(name)
  const peer = make_base(name, store, key, fast)
  await peer.ready()
  const started_empty = b4a.equals(peer.core.key, peer._viewStore.getBootstrapSystemKey()) && peer.system.indexers.length === 0
  told.length = 0
  const links = first.map(other => connect(other, store))
  await settle(peer)
  for (const other of later) links.push(connect(other, store))
  if (later.length) await settle(peer)
  const view = await values(peer.view).catch(() => [])
  const told_fake = told.some(t => t.peer === peer && b4a.equals(t.key, sides.fake_system))
  for (const link of links) destroy(link)
  await peer.close().catch(() => {})
  await store.close().catch(() => {})
  return { view, started_empty, told_fake, is_fake: same(view, sides.fake), is_honest: same(view, sides.honest) }
}

/***************************************
HELPERS
***************************************/
function make_store (name, folder = name, opts = {}) {
  const store = new Corestore(path.join(dir, folder), opts)
  owners.set(store.storage, name)
  return store
}

function make_base (name, store, key, fast = true) {
  const base = new Autobase(store, key, { valueEncoding: 'json', open: open_view, apply, ackInterval: 50, ackThreshold: 0, fastForward: fast })
  base.on('error', err => events.push(`${name} error: ${err.message}`))
  base.on('warning', err => events.push(`${name} warning: ${err.message}`))
  return base
}

function open_view (store) { return store.get('log', { valueEncoding: 'json' }) }

async function apply (nodes, view, host) {
  for (const node of nodes) {
    if (node.value === null) continue
    if (node.value.add) await host.addWriter(b4a.from(node.value.add, 'hex'), { indexer: true })
    else if (node.value.remove) await host.removeWriter(b4a.from(node.value.remove, 'hex'))
    else await view.append(node.value)
  }
}

async function removed (b, a_key, c) {
  const info = await b.system.get(a_key)
  return info && info.isRemoved && b.system.indexers.length === 2 && b.view.signedLength === b.view.length && c.view.signedLength === c.view.length
}

// hypercore freezes a copy when it finds 2 signed versions for the same length, remember which copy it was
function watch_conflicts () {
  const check = Core.prototype.checkConflict
  Core.prototype.checkConflict = async function (proof, from) {
    const found = await check.call(this, proof, from)
    if (found) frozen.set(owners.get(this.db), this)
    return found
  }
}

// remember which system core a peer gets told to jump to
function watch_jumps () {
  const queue = Autobase.prototype._queueStaticFastForward
  Autobase.prototype._queueStaticFastForward = function (key) {
    told.push({ peer: this, key: b4a.from(key) })
    return queue.call(this, key)
  }
}

function is_frozen (session) { return !!session.core.header.frozen }

async function values (view) {
  const out = []
  for (let i = 0; i < view.length; i++) out.push(await view.get(i))
  return out
}

function connect (store_a, store_b) {
  const stream_a = store_a.replicate(true)
  const stream_b = store_b.replicate(false)
  stream_a.pipe(stream_b).pipe(stream_a)
  stream_a.on('error', () => {})
  stream_b.on('error', () => {})
  return [stream_a, stream_b]
}

function destroy (streams) { for (const stream of streams) stream.destroy() }

// wait till the view stops changing for a bit
async function settle (base) {
  let last = -1
  let same_for = 0
  for (let i = 0; i < 200 && same_for < 30; i++) {
    await base.update().catch(() => {})
    const now = base.view.length * 1000 + base.view.signedLength
    if (now === last) same_for++
    else {
      same_for = 0
      last = now
    }
    await sleep(100)
  }
}

async function until (check, max = 600) {
  for (let i = 0; i < max; i++) {
    if (await check()) return true
    await sleep(100)
  }
  return false
}

// with 2 indexers the newest entries only get signed once more entries come in, so it can write small ticks
async function wait_for (done, bases, tick = false, max = 300) {
  for (let i = 0; i < max; i++) {
    for (const base of bases) await base.update()
    if (await done()) return
    if (tick && i % 10 === 9) await bases[0].append(null)
    await sleep(100)
  }
  throw new Error('timed out')
}

function show (text, ok) {
  results.push(ok)
  log(`${ok ? 'ok    ' : 'NOT ok'} ${text}`)
}

function same (x, y) { return JSON.stringify(x) === JSON.stringify(y) }
function sleep (ms) { return new Promise(resolve => setTimeout(resolve, ms)) }
function hex (buffer) { return b4a.toString(buffer, 'hex') }
function cleanup () { fs.rmSync(dir, { recursive: true, force: true }) }
function on_done () {
  cleanup()
  process.exit(results.length && results.every(ok => ok) ? 0 : 1)
}
function on_error (err) {
  cleanup()
  log('FAILED', err)
  process.exit(1)
}
