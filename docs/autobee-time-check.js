// how much can a writers clock mess with the order in autobee? plain autobee, more in docs/autobase-autobee.md
// run with: npm install --no-save autobee@2.14.0 && node docs/autobee-time-check.js (autobee isnt one of our deps)
// a, b and c, a made the base. a new writer has weight 0 till it points to an approval, so first everyone writes once
// 1. c is offline with its clock a year behind and writes z after x and y. z jumps in front of them
//    same thing with c still at weight 0, then z stays behind, so weight counts first, then time
// 2. c is online and saw x and y, clock a year behind. z stays after them, it never stamps earlier than what it saw
// 3. c's clock is 3h ahead. nobody shows z till the clock catches up, the rest keeps working
// 4. c's clock is right but everyone elses is 3h behind. z waits, and a's next write too. once the clocks are fine
//    both show up everywhere in the same order (the 2h check uses the receivers own clock)
const fs = require('fs')
const os = require('os')
const path = require('path')
const Corestore = require('corestore')
const Autobee = require('autobee')
const b4a = require('b4a')

const HOUR = 3600 * 1000
const YEAR = 365 * 24 * HOUR
const real_now = Date.now
let shift = 0 // moves the clock of every peer in this process
let c_offset = 0 // moves only c's clock
Date.now = () => real_now() + shift
const streams = new Set()
const results = []
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autobee-time-check-'))
main().then(on_done, on_error)

async function main () {
  console.log(`autobee ${require('autobee/package.json').version}, corestore ${require('corestore/package.json').version}`)
  await offline_c('1.', true)
  await offline_c('c at weight 0', false)
  await online_c()
  await c_ahead()
  await receivers_behind()
}

async function offline_c (name, weighted) {
  console.log(`\n${name} c offline, weight ${weighted ? 2 : 0}, clock 1 year behind`)
  const { a, b, c, links } = await three(name, weighted)
  c_offset = -YEAR
  links.forEach(cut)
  connect(a, b)
  await a.append(enc('x'))
  await until([a, b], async () => (await order(b)).includes('x'))
  await b.append(enc('y'))
  await until([a, b], async () => (await order(a)).includes('y'))
  await c.append(enc('z'))
  connect(a, c)
  connect(b, c)
  const o = await agree([a, b, c], ['x', 'y', 'z'])
  const want = weighted ? 'z,x,y' : 'x,y,z'
  show(`${name} a ${o[0].join(' ')} | b ${o[1].join(' ')} | c ${o[2].join(' ')}, ${weighted ? 'z in front of x and y' : 'z after x and y'}`, o.every(x => x.join() === want))
  await close(a, b, c)
}

async function online_c () {
  console.log('\n2. c online, clock 1 year behind')
  const { a, b, c } = await three('2', true)
  c_offset = -YEAR
  await a.append(enc('x'))
  await until([a, b, c], async () => (await order(b)).includes('x'))
  await b.append(enc('y'))
  await until([a, b, c], async () => (await order(c)).includes('y'))
  await c.append(enc('z'))
  const o = await agree([a, b, c], ['x', 'y', 'z'])
  show(`2. a ${o[0].join(' ')} | b ${o[1].join(' ')} | c ${o[2].join(' ')}, z stays after x and y`, o.every(x => x.join() === 'x,y,z'))
  await close(a, b, c)
}

async function c_ahead () {
  console.log('\n3. c online, clock 3h ahead')
  const { a, b, c } = await three('3', true)
  await a.append(enc('x'))
  await until([a, b, c], async () => (await order(c)).includes('x'))
  c_offset = 3 * HOUR
  await c.append(enc('z'))
  await sleep(2000)
  await a.append(enc('p'))
  await until([a, b], async () => (await order(b)).includes('p'))
  await sleep(2000)
  let o = await Promise.all([a, b, c].map(db => order(db)))
  show(`3. a ${o[0].join(' ')} | b ${o[1].join(' ')} | c ${o[2].join(' ')}, nobody shows z, p arrived`, o.every(x => !x.includes('z')) && o[1].includes('p'))
  shift = 2 * HOUR // z is less than 2h ahead now
  o = await agree([a, b, c], ['x', 'z', 'p'])
  show(`3. clock 2h on, a ${o[0].join(' ')} | b ${o[1].join(' ')} | c ${o[2].join(' ')}, z on all 3, same order`, o.every(x => x.includes('z') && x.join() === o[0].join()))
  shift = 0
  await close(a, b, c)
}

async function receivers_behind () {
  console.log('\n4. c clock right, every receivers clock 3h behind')
  const { a, b, c } = await three('4', true)
  await a.append(enc('x'))
  await until([a, b, c], async () => (await order(c)).includes('x'))
  shift = -3 * HOUR
  c_offset = 3 * HOUR // c stamps the real time
  await c.append(enc('z'))
  await sleep(2000)
  await a.append(enc('p'))
  await sleep(3000)
  let o = await Promise.all([a, b, c].map(db => order(db)))
  show(`4. a ${o[0].join(' ')} | b ${o[1].join(' ')} | c ${o[2].join(' ')}, z and p held back on a and b`, [o[0], o[1]].every(x => !x.includes('z') && !x.includes('p')))
  shift = 0
  c_offset = 0
  o = await agree([a, b, c], ['x', 'z', 'p'])
  show(`4. clocks right, a ${o[0].join(' ')} | b ${o[1].join(' ')} | c ${o[2].join(' ')}, z and p on all 3, same order`, o.every(x => x.includes('z') && x.includes('p') && x.join() === o[0].join()))
  await close(a, b, c)
}

// a, b, c connected, b and c added by a. weighted: a writes, then b and c write, so they point to an approval
async function three (name, weighted) {
  c_offset = 0
  const a = await open(path.join(dir, name, 'a'), null)
  const b = await open(path.join(dir, name, 'b'), a.key)
  const c = await open(path.join(dir, name, 'c'), a.key, { now: () => Date.now() + c_offset })
  const links = [connect(a, b), connect(a, c), connect(b, c)]
  await a.append(enc({ add: hex(b.local.key) }))
  await a.append(enc({ add: hex(c.local.key) }))
  await until([a, b, c], () => b.writable && c.writable)
  if (weighted) {
    await a.append(enc('start'))
    await until([a, b, c], async () => (await order(b, true)).includes('start') && (await order(c, true)).includes('start'))
    await b.append(enc('b-hi'))
    await c.append(enc('c-hi'))
    await until([a, b, c], async () => (await Promise.all([a, b, c].map(db => order(db, true)))).every(o => o.includes('b-hi') && o.includes('c-hi')))
  }
  for (const db of [b, c]) {
    const rec = await a.system.get(db.local.key)
    console.log(`  ${db === b ? 'b' : 'c'} weight as seen by a: ${rec.weight}`)
  }
  return { a, b, c, links }
}

/***************************************
HELPERS
***************************************/
async function open (dir, key, opts = {}) {
  const db = new Autobee(new Corestore(dir), key, { apply, ...opts })
  await db.ready()
  return db
}

// every value goes to log/<n> in the order apply sees it
async function apply (nodes, view, host) {
  for (const node of nodes) {
    const op = JSON.parse(b4a.toString(node.value))
    if (op.add) { await host.addWriter(b4a.from(op.add, 'hex')); continue }
    const count = await view.get(b4a.from('count'))
    const n = count ? Number(b4a.toString(count.value)) : 0
    const w = view.write()
    w.tryPut(b4a.from('log/' + String(n).padStart(4, '0')), b4a.from(op))
    w.tryPut(b4a.from('count'), b4a.from(String(n + 1)))
    await w.flush()
  }
}

const SETUP = ['start', 'b-hi', 'c-hi']
async function order (db, setup = false) {
  await db.update()
  const out = []
  for await (const { value } of db.view.createReadStream({ gte: b4a.from('log/'), lt: b4a.from('log0') })) {
    const v = b4a.toString(value)
    if (setup || !SETUP.includes(v)) out.push(v)
  }
  return out
}

// waits till every db has every value, then returns the orders
async function agree (dbs, values) {
  await until(dbs, async () => (await Promise.all(dbs.map(db => order(db)))).every(o => values.every(v => o.includes(v))))
  return Promise.all(dbs.map(db => order(db)))
}

async function close (...dbs) {
  for (const s of [...streams]) s.destroy()
  streams.clear()
  for (const db of dbs) await db.close()
}

function show (text, ok) {
  results.push(ok)
  console.log(`${ok ? 'ok    ' : 'NOT ok'} ${text}`)
}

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
