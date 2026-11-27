// what if a writer signs blocks again that it already signed, without bumping the fork? plain autobase 7
// run with: node docs/same-fork-check.js
// a and b both write, then b truncates its own core with { fork: 0 } and writes other stuff over it, so the same
// lengths are signed twice on fork 0. after that 2 new peers show up and talk to b first, then to a.
// h fast forwards, g doesnt. 3 cases, b does nothing, a removed b first, or b is still a writer (like a stolen
// phone nobody removed yet). hypercore sometimes logs a conflict in between, thats fine

const path = require('path')
const os = require('os')
const fs = require('fs')
const Corestore = require('corestore')
const Autobase = require('autobase')
const b4a = require('b4a')

const results = []
const events = []
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'same-fork-check-'))
main().then(on_done, on_error)

async function main () {
  console.log(`autobase ${require('autobase/package.json').version}, hypercore ${require('hypercore/package.json').version}`)
  await run('b does nothing', { rewrite: false, remove: true })
  await run('rewrite-removed', { rewrite: true, remove: true })
  await run('rewrite-not-removed', { rewrite: true, remove: false })
}

async function run (name, { rewrite, remove }) {
  console.log(`\n${name}: ${remove ? 'a removes b' : 'b stays a writer'}, ${rewrite ? 'then b signs other blocks for the same lengths on fork 0' : 'b does nothing'}`)
  const store_a = new Corestore(path.join(dir, name, 'a'))
  const store_b = new Corestore(path.join(dir, name, 'b'))
  const a = make_base('a', store_a, null)
  await a.ready()
  const b = make_base('b', store_b.session(), a.key)
  await b.ready()
  const b_key = b4a.from(b.local.key)
  let ab = connect(store_a, store_b)
  await a.append({ add: hex(b_key) })
  await wait_for(() => b.isIndexer, [a, b])
  await a.append('a0')
  await b.append('b0')
  await b.append('b1')
  await a.append('a1')
  await wait_for(() => a.view.signedLength >= 4 && a.view.signedLength === a.view.length && b.view.signedLength === b.view.length, [a, b], true)
  if (remove) {
    await a.append({ remove: hex(b_key) })
    await wait_for(async () => { const info = await a.system.get(b_key); return info && info.isRemoved && a.system.indexers.length === 1 }, [a, b])
  }
  await a.append('a2')
  await wait_for(() => a.view.length >= 5 && (!remove || a.view.signedLength === a.view.length), [a])
  const want = await values(a.view)
  console.log(`a's view: ${JSON.stringify(want)}, signed length ${a.view.signedLength}`)
  destroy(ab)
  await b.close()
  if (rewrite) {
    const own = store_b.get({ key: b_key })
    await own.ready()
    const old_length = own.length
    const old_hash = hex(await own.treeHash(old_length))
    await own.truncate(1, { fork: 0 })
    const junk = []
    for (let i = 1; own.length + junk.length < old_length + 2; i++) junk.push(b4a.from('junk-' + i))
    await own.append(junk)
    const new_hash = hex(await own.treeHash(old_length))
    show(`1. b's input core is on fork ${own.fork}, length ${own.length} (was ${old_length}), the hash at ${old_length} is ${new_hash === old_hash ? 'the same' : 'different'}`, own.fork === 0 && own.length === old_length + 2 && new_hash !== old_hash)
  }
  ab = connect(store_a, store_b)
  for (let i = 0; i < 20; i++) {
    await a.update()
    await sleep(100)
  }
  const view_a = await values(a.view)
  const appended = await a.append('a3').then(() => true, () => false)
  if (rewrite) show(`2. a keeps its view ${JSON.stringify(view_a)}, a can append ${appended}`, same(view_a, want) && appended)
  const peers = [['h, fast forwards', true], ['g, fastForward false', false]]
  for (const [label, fast] of peers) {
    const store_p = new Corestore(path.join(dir, name, label[0]))
    const p = make_base(label, store_p, a.key, fast)
    await p.ready()
    const links = [connect(store_b, store_p)]
    for (let i = 0; i < 30; i++) {
      await p.update().catch(() => {})
      await sleep(100)
    }
    links.push(connect(store_a, store_p))
    const caught_up = await wait_for(() => p.view.length >= want.length, [p], false, 150).then(() => true, () => false)
    const got = await values(p.view).catch(err => 'unreadable, ' + err.message)
    const text = `new peer ${label}, b first then a: view ${JSON.stringify(got)}`
    const stuck = !caught_up || !same(got.slice(0, want.length), want)
    if (!rewrite) show(`   ${text}, same as a`, !stuck)
    else if (remove && fast) console.log(`   ${text}, ${stuck ? 'STUCK' : 'same as a'} (sometimes stuck, sometimes not)`)
    else show(`${remove ? 3 : 4}. ${text}, stuck`, stuck)
    for (const link of links) destroy(link)
    await p.close().catch(() => {})
  }
  console.log(`errors / warnings: ${events.length ? events.join(' | ') : 'none'}`)
  destroy(ab)
  await a.close().catch(() => {})
  await store_a.close()
  await store_b.close()
}

/***************************************
HELPERS
***************************************/
function make_base (name, store, key, fast = true) {
  const base = new Autobase(store, key, { valueEncoding: 'json', open: open_view, apply, ackInterval: 50, ackThreshold: 0, fastForward: fast })
  base.on('error', err => events.push(`${name} error: ${err.message}`))
  base.on('warning', err => events.push(`${name} warning: ${err.message}`))
  return base
}

function open_view (store) { return store.get('log', { valueEncoding: 'json' }) }

async function apply (nodes, view, host) {
  for (const node of nodes) {
    if (node.value.add) await host.addWriter(b4a.from(node.value.add, 'hex'), { indexer: true })
    else if (node.value.remove) await host.removeWriter(b4a.from(node.value.remove, 'hex'))
    else await view.append(node.value)
  }
}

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

// with 2 indexers the newest entries only get signed once more entries come in, so it can write small ticks
async function wait_for (done, bases, tick = false, max = 300) {
  for (let i = 0; i < max; i++) {
    for (const base of bases) await base.update()
    if (await done()) return
    if (tick && i % 10 === 9) await bases[0].append('tick')
    await sleep(100)
  }
  throw new Error('timed out')
}

function show (text, ok) {
  results.push(ok)
  console.log(`${ok ? 'ok    ' : 'NOT ok'} ${text}`)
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
  console.log('FAILED', err)
  process.exit(1)
}
