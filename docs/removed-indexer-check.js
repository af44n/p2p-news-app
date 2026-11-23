// can a removed indexer stop new peers from catching up? plain autobase 7, results in docs/autobase-checks.md
// run with: node docs/removed-indexer-check.js
// serapaths question (worklog-57 thread, 22 nov): an indexer gets removed, then signs invalid blocks with its keypair and
// destroys its local core. can a new peer that wants all data since genesis still catch up?
// a (bootstrap) and b are indexers, both write, a removes b and writes more alone. then once as a control where b does
// nothing, and once where b truncates its own input core and appends junk (fork 1, signed with b's key). b meets a again,
// then new peers join, one that fast forwards (the default) and ones with fastForward: false, that apply every node
// 1. control: a keeps b's input core on fork 0, every new peer gets a's view
// 2. rewrite: a keeps its signed view, but a's copy of b's input core goes to fork 1 too. a higher fork signed by the
//    core's key is a normal truncate for hypercore (replicator.js `data.fork > this.core.state.fork`), a conflict is only
//    2 signatures for the same length on the same fork (`checkConflict` in hypercore lib/core.js)
// 3. rewrite: the peer that fast forwards gets a's view, it starts from what is signed
// 4. rewrite: the peers with fastForward: false get stuck, also the one that only talks to a, no error or warning

const path = require('path')
const os = require('os')
const fs = require('fs')
const Corestore = require('corestore')
const Autobase = require('autobase')
const b4a = require('b4a')

const results = []
const events = []
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'removed-indexer-check-'))
main().then(on_done, on_error)

async function main () {
  await run('control', false)
  await run('rewrite', true)
}

async function run (name, rewrite) {
  console.log(`\n${name}: ${rewrite ? 'b truncates its input core and appends junk after it was removed' : 'b does nothing after it was removed'}`)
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
  await a.append({ remove: hex(b_key) })
  await wait_for(async () => { const info = await a.system.get(b_key); return info && info.isRemoved && a.system.indexers.length === 1 }, [a, b])
  await a.append('a2')
  await wait_for(() => a.view.signedLength === a.view.length && a.view.length >= 5, [a])
  const want = await values(a.view)
  console.log(`a's signed view: ${JSON.stringify(want)}`)
  destroy(ab)
  await b.close()
  if (rewrite) {
    const own = store_b.get({ key: b_key })
    await own.ready()
    await own.truncate(1)
    await own.append([b4a.from('junk-1'), b4a.from('junk-2'), b4a.from('junk-3'), b4a.from('junk-4')])
    console.log(`b's own input core now: length ${own.length} fork ${own.fork}`)
  }
  ab = connect(store_a, store_b)
  for (let i = 0; i < 20; i++) {
    await a.update()
    await sleep(100)
  }
  destroy(ab) // cut from b before looking, so opening the core here cant pull anything from b
  const b_on_a = store_a.get({ key: b_key })
  await b_on_a.ready()
  const view_a = await values(a.view)
  if (rewrite) {
    show(`2. a keeps its signed view ${JSON.stringify(view_a)}`, same(view_a, want))
    show(`   a's copy of b's input core is on fork ${b_on_a.fork} now, length ${b_on_a.length}, block 1 stored: ${await b_on_a.has(1)}`, b_on_a.fork === 1 && !(await b_on_a.has(1)))
  } else {
    show(`1. a's copy of b's input core stays on fork ${b_on_a.fork}, length ${b_on_a.length}`, b_on_a.fork === 0)
  }
  await b_on_a.close()
  const peers = [['fast forwards, talks to a and b', true, true], ['fastForward false, talks to a and b', false, true], ['fastForward false, talks only to a', false, false]]
  for (const [label, fast, to_b] of peers) {
    const store_p = new Corestore(path.join(dir, name, label.replace(/\W+/g, '-')))
    const p = make_base(label, store_p, a.key, fast)
    await p.ready()
    const links = [connect(store_a, store_p)]
    if (to_b) links.push(connect(store_b, store_p))
    const caught_up = await wait_for(() => p.view.length >= want.length, [p], false, 150).then(() => true, () => false)
    const got = await values(p.view)
    const text = `new peer (${label}): view ${JSON.stringify(got)}, signed length ${p.view.signedLength}`
    if (!rewrite || fast) show(`${rewrite ? '3.' : '  '} ${text}, same as a`, caught_up && same(got, want))
    else show(`4. ${text}, stuck after 15s`, !caught_up && got.length < want.length)
    for (const link of links) destroy(link)
    await p.close()
  }
  console.log(`errors / warnings: ${events.length ? events.join(' | ') : 'none'}`)
  await a.close()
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
