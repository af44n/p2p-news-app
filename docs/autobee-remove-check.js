// who wins when 2 writers remove each other in autobee? plain autobee, more in docs/autobase-autobee.md
// run with: npm install --no-save autobee@2.14.0 && node docs/autobee-remove-check.js (autobee isnt one of our deps)
// a made the base, b and c are writers. c goes offline with d and e, they only talk to c. a removes c and b writes
// after that. offline c adds d and e and removes a and b, then d and e write once. then everyone meets again
// 1. everyone has weight 2 and c acts first. c wins, a and b are removed
// 2. everyone has weight 2 and a acts first. c is removed, but d and e still end up as writers (c's nodes carry
//    their approvals and those still count, see the autobee doc)
// 3. c still has weight 0 and acts first. c loses anyway, so in 1 its the weight that let c win, not being first
const fs = require('fs')
const os = require('os')
const path = require('path')
const Corestore = require('corestore')
const Autobee = require('autobee')
const b4a = require('b4a')

const streams = new Set()
const results = []
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autobee-remove-check-'))
main().then(on_done, on_error)

async function main () {
  console.log(`autobee ${require('autobee/package.json').version}, corestore ${require('corestore/package.json').version}`)
  await race('1', { weighted: true, c_first: true })
  await race('2', { weighted: true, c_first: false })
  await race('3', { weighted: false, c_first: true })
}

async function race (name, { weighted, c_first }) {
  console.log(`\n${name}. ${weighted ? 'all weight 2' : 'c weight 0'}, ${c_first ? 'c' : 'a'} acts first`)
  const a = await open(path.join(dir, name, 'a'), null)
  const [b, c, d, e] = await Promise.all(['b', 'c', 'd', 'e'].map(n => open(path.join(dir, name, n), a.key)))
  const dbs = { a, b, c, d, e }
  const keys = Object.fromEntries(Object.entries(dbs).map(([n, db]) => [n, hex(db.local.key)]))
  let links = [connect(a, b), connect(a, c), connect(b, c)]
  await a.append(enc({ add: keys.b }))
  await a.append(enc({ add: keys.c }))
  await until([a, b, c], () => b.writable && c.writable)
  if (weighted) {
    await a.append(enc({ v: 'start' }))
    await until([a, b, c], async () => (await order(b)).includes('start') && (await order(c)).includes('start'))
    await b.append(enc({ v: 'b: hi' }))
    await c.append(enc({ v: 'c: hi' }))
    await until([a, b, c], async () => (await Promise.all([a, b, c].map(db => order(db)))).every(o => o.includes('b: hi') && o.includes('c: hi')))
  }
  console.log(`  before c goes offline, as seen by a: ${await writers(a, keys, 'abc')}`)
  links.forEach(cut)
  links = [connect(a, b), connect(c, d), connect(c, e), connect(d, e)]
  const online = async () => {
    await a.append(enc({ remove: keys.c, v: 'a: remove c' }))
    await until([a, b], async () => (await order(b)).includes('a: remove c'))
    await b.append(enc({ v: 'b: ok' }))
    await until([a, b], async () => (await order(a)).includes('b: ok'))
  }
  const offline = async () => {
    await c.append(enc({ add: keys.d, v: 'c: add d' }))
    await c.append(enc({ add: keys.e, v: 'c: add e' }))
    await until([c, d, e], () => d.writable && e.writable)
    await c.append(enc({ remove: keys.a, v: 'c: remove a' }))
    await c.append(enc({ remove: keys.b, v: 'c: remove b' }))
    await until([c, d, e], async () => (await order(d)).includes('c: remove b') && (await order(e)).includes('c: remove b'))
    await d.append(enc({ v: 'd: hi' }))
    await e.append(enc({ v: 'e: hi' }))
    await until([c, d, e], async () => (await order(c)).includes('d: hi') && (await order(c)).includes('e: hi'))
  }
  if (c_first) {
    await offline()
    await online()
  } else {
    await online()
    await offline()
  }
  links.push(connect(a, c), connect(b, c), connect(a, d), connect(b, e))
  const all = Object.values(dbs)
  await until(all, async () => same(await Promise.all(all.map(db => order(db)))) && (await order(a)).includes(weighted ? 'd: hi' : 'b: ok'))
  await sleep(2000) // nothing may change after that
  const orders = await Promise.all(all.map(db => order(db)))
  const seen = await writers(a, keys, 'abcde')
  console.log(`  order on all 5: ${orders[0].join(' / ')}`)
  console.log(`  writers as seen by a: ${seen}`)
  const removed = n => seen.includes(`${n}:REMOVED`)
  const views_agree = same(orders)
  if (name === '1') show(`1. a and b removed, c d e weight 2, every view the same ${views_agree}`, views_agree && removed('a') && removed('b') && seen.includes('c:w2 d:w2 e:w2'))
  if (name === '2') show(`2. c removed, a b d e weight 2, c's removes arent in the view, d and e's writes are, every view the same ${views_agree}`, views_agree && removed('c') && seen.includes('a:w2 b:w2') && seen.includes('d:w2 e:w2') && !orders[0].includes('c: remove a') && orders[0].includes('d: hi'))
  if (name === '3') show(`3. c removed even tho it acted first, its offline work isnt in the view, every view the same ${views_agree}`, views_agree && removed('c') && !removed('a') && !removed('b') && !orders[0].some(v => v.startsWith('c: ')))
  for (const s of [...streams]) s.destroy()
  streams.clear()
  for (const db of all) await db.close()
}

/***************************************
HELPERS
***************************************/
async function open (dir, key) {
  const db = new Autobee(new Corestore(dir), key, { apply })
  await db.ready()
  return db
}

// every value goes to log/<n> in the order apply sees it
async function apply (nodes, view, host) {
  for (const node of nodes) {
    const op = JSON.parse(b4a.toString(node.value))
    if (op.add) await host.addWriter(b4a.from(op.add, 'hex'))
    if (op.remove) await host.removeWriter(b4a.from(op.remove, 'hex'))
    if (!op.v) continue
    const count = await view.get(b4a.from('count'))
    const n = count ? Number(b4a.toString(count.value)) : 0
    const w = view.write()
    w.tryPut(b4a.from('log/' + String(n).padStart(4, '0')), b4a.from(op.v))
    w.tryPut(b4a.from('count'), b4a.from(String(n + 1)))
    await w.flush()
  }
}

async function order (db) {
  await db.update()
  const out = []
  for await (const { value } of db.view.createReadStream({ gte: b4a.from('log/'), lt: b4a.from('log0') })) out.push(b4a.toString(value))
  return out
}

// what a device's system says about each writer: REMOVED, w<weight> or unknown
async function writers (db, keys, names) {
  const out = []
  for (const n of names) {
    const rec = await db.system.get(b4a.from(keys[n], 'hex'))
    out.push(`${n}:${!rec ? 'unknown' : rec.isRemoved ? 'REMOVED' : 'w' + rec.weight}`)
  }
  return out.join(' ')
}

function show (text, ok) {
  results.push(ok)
  console.log(`${ok ? 'ok    ' : 'NOT ok'} ${text}`)
}

function same (orders) { return orders.every(o => o.join() === orders[0].join()) }
function enc (v) { return b4a.from(JSON.stringify(v)) }
function hex (buf) { return b4a.toString(buf, 'hex') }
function connect (x, y) { const s1 = x.replicate(true); const s2 = y.replicate(false); s1.pipe(s2).pipe(s1); streams.add(s1); streams.add(s2); return [s1, s2] }
function cut ([s1, s2]) { s1.destroy(); s2.destroy(); streams.delete(s1); streams.delete(s2) }
function sleep (ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

// autobee has no event for "new data applied", so on every bit of replication data the dbs apply (update) and done() is
// checked, like in autobee-finality-check.js. the timer only turns a hang into an error
function until (dbs, done, ms = 60000) {
  return new Promise((resolve, reject) => {
    const watched = [...streams]
    let finished = false
    const timer = setTimeout(() => stop(new Error('timed out')), ms)
    const check = async () => {
      if (finished) return
      for (const db of dbs) await db.update()
      if (finished || !(await done())) return
      stop()
    }
    function stop (err) {
      finished = true
      clearTimeout(timer)
      for (const s of watched) s.off('data', on_data)
      err ? reject(err) : resolve()
    }
    function on_data () { check().catch(stop) }
    for (const s of watched) s.on('data', on_data)
    check().catch(stop)
  })
}

function cleanup () { fs.rmSync(dir, { recursive: true, force: true }) }
function on_done () {
  cleanup()
  process.exit(results.length && results.every(ok => ok) ? 0 : 1)
}
function on_error (err) {
  cleanup()
  console.log('FAILED', err)
  process.exit(1)
}
