// the first steps of an autobase, for docs/autobase-model.md. plain autobase 7, 2 devices
// run with: node docs/autobase-steps-check.js
// 1. the autobase key is the key of the first devices own writer core, the system core and the view have their own keys
// 2. the first device is an indexer from the start, the system core says so
// 3. an append is one block in the devices own writer core, `{ version, node: { heads, value }, checkpoint, ... }`,
//    and apply turned it into the view
// 4. a node links other nodes by { key, length } (its heads), only the newest ones that nothing else it has links already
//    (often just its own last node, an ack that linked the rest). so a's node a2, written after a applied b's b1, has b1 in
//    its past when u follow the heads back, not always in its own heads. (b's view had a's a1 and b's next node still didnt
//    have a1 in its past in 1 of 3 runs of an older version of this check, not explained)
// 5. an ack is a block with no value (`append(null)` in autobase `ack()`), it only links what that indexer has seen
// 6. a and b put their signatures into their own nodes, and the view is only signed as far as both of them signed it
// 7. a device c that joins late with a lot to catch up doesnt apply every node, it jumps to what a and b signed
//    (fast forward). with only a few small nodes it sometimes applies them all before the jump is ready, then
//    autobase skips the jump (`_applyFastForward`, it has to be at least 16 system blocks ahead), so a and b write a lot first

const path = require('path')
const os = require('os')
const fs = require('fs')
const Corestore = require('corestore')
const Autobase = require('autobase')
const b4a = require('b4a')
const { OplogMessage } = require('autobase/lib/messages.js') // how autobase encodes a writer core block

const results = []
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autobase-steps-check-'))
main().then(on_done, on_error)

async function main () {
  const store_a = new Corestore(path.join(dir, 'a'))
  const store_b = new Corestore(path.join(dir, 'b'))
  const a = make_base(store_a, null)
  await a.ready()
  show(`1. autobase key ${short(a.key)} = a's own writer core ${short(a.local.key)}, system core ${short(a.core.key)}, view ${short(a.view.key)}`, b4a.equals(a.key, a.local.key) && !b4a.equals(a.key, a.core.key) && !b4a.equals(a.key, a.view.key))
  await a.append('hello')
  await a.update()
  const record = await a.system.get(a.local.key)
  show(`2. the system core has a as indexer ${record.isIndexer}, ${a.system.indexers.length} indexer(s)`, record.isIndexer === true && a.system.indexers.length === 1)
  const block = await a.local.get(a.local.length - 1)
  const value = block.node.value === null ? null : JSON.parse(b4a.toString(block.node.value))
  show(`3. a's writer core block ${a.local.length - 1} has fields ${Object.keys(block).join(', ')}, node.value ${JSON.stringify(value)}, a's view ${JSON.stringify(await values(a.view))}`, value === 'hello' && 'checkpoint' in block && (await values(a.view)).includes('hello'))
  const b = make_base(store_b, a.key)
  await b.ready()
  const streams = connect(store_a, store_b)
  await a.append({ add: b4a.toString(b.local.key, 'hex') })
  await wait_for(() => b.writable, [a, b])
  await a.append('a1')
  await wait_for(async () => (await values(b.view)).includes('a1'), [a, b])
  await b.append('b1')
  const b1_length = b.local.length
  await wait_for(async () => (await values(a.view)).includes('b1'), [a, b])
  await a.append('a2')
  const a_block = await a.local.get(a.local.length - 1)
  const heads = a_block.node.heads.map(head => `${short(head.key)}:${head.length}`)
  const past = await linked(store_a, a.local.key, a.local.length)
  const b_seen = past.get(b4a.toString(b.local.key, 'hex')) || 0
  show(`4. a's node a2 has heads ${heads.join(', ')}. following them back it reaches b's writer core ${short(b.local.key)} up to length ${b_seen}, b1 is at ${b1_length}`, b_seen >= b1_length)
  const acks = []
  for (const [name, base] of [['a', a], ['b', b]]) {
    for (let i = 0; i < base.local.length; i++) {
      const node = (await base.local.get(i)).node
      if (node.value === null) acks.push(`${name}[${i}] links ${node.heads.map(head => `${short(head.key)}:${head.length}`).join(', ') || 'nothing'}`)
    }
  }
  if (!acks.length) {
    await a.ack()
    const node = (await a.local.get(a.local.length - 1)).node
    if (node.value === null) acks.push(`a[${a.local.length - 1}] (asked with ack()) links ${node.heads.map(head => `${short(head.key)}:${head.length}`).join(', ') || 'nothing'}`)
  }
  show(`5. acks, blocks with no value: ${acks.join(' | ') || 'none'}`, acks.length > 0)
  for (let i = 0; i < 50; i++) {
    await a.append('a-more-' + i)
    await b.append('b-more-' + i)
  }
  await wait_for(async () => a.view.signedLength === a.view.length && b.view.length === a.view.length, [a, b])
  const [by_a, by_b] = [await signed_by(a), await signed_by(b)]
  show(`6. a's nodes sign the view up to ${by_a}, b's up to ${by_b}, a's view is signed up to ${a.view.signedLength}`, by_a > 0 && by_b > 0 && a.view.signedLength <= Math.min(by_a, by_b))
  const store_c = new Corestore(path.join(dir, 'c'))
  const stats = { nodes: 0 }
  const c = make_base(store_c, a.key, stats)
  let jumped = false
  c.on('fast-forward', () => { jumped = true })
  await c.ready()
  streams.push(...connect(store_a, store_c))
  const want = await values(a.view)
  await wait_for(() => c.view.length >= want.length, [c])
  const got = (await values(c.view)).slice(0, want.length)
  const nodes = a.local.length + b.local.length
  show(`7. c joined late, fast forward ${jumped}, same view as a ${JSON.stringify(got) === JSON.stringify(want)}, apply saw ${stats.nodes} of the ${nodes} nodes`, jumped && JSON.stringify(got) === JSON.stringify(want) && stats.nodes < nodes)
  for (const stream of streams) stream.destroy()
}

/***************************************
HELPERS
***************************************/
// stats counts the nodes apply sees on that device
function make_base (store, key, stats = null) {
  const on_apply = stats ? (nodes, view, host) => { stats.nodes += nodes.length; return apply(nodes, view, host) } : apply
  return new Autobase(store, key, { valueEncoding: 'json', open: open_view, apply: on_apply, ackInterval: 50, ackThreshold: 0 })
}

// how far a device signed the view, from the checkpoints in its own nodes
async function signed_by (base) {
  let length = 0
  for (let i = 0; i < base.local.length; i++) {
    const checkpoint = (await base.local.get(i)).checkpoint
    const user = checkpoint && checkpoint.user[0] && checkpoint.user[0].checkpoint
    if (user) length = Math.max(length, user.length)
  }
  return length
}

function open_view (store) { return store.get('log', { valueEncoding: 'json' }) }

async function apply (nodes, view, host) {
  for (const node of nodes) {
    if (node.value.add) await host.addWriter(b4a.from(node.value.add, 'hex'), { indexer: true })
    else await view.append(node.value)
  }
}

// follows a node's heads back (and each writers own earlier nodes), returns per writer core the highest length reached
async function linked (store, key, length) {
  const reached = new Map()
  const todo = [{ key, length }]
  while (todo.length) {
    const { key, length } = todo.pop()
    const id = b4a.toString(key, 'hex')
    if ((reached.get(id) || 0) >= length) continue
    const from = reached.get(id) || 0
    reached.set(id, length)
    const core = store.get({ key, valueEncoding: OplogMessage })
    await core.ready()
    for (let i = from; i < length; i++) for (const head of (await core.get(i)).node.heads) todo.push(head)
    await core.close()
  }
  return reached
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
  return [stream_a, stream_b]
}

async function wait_for (done, bases) {
  for (let i = 0; i < 300; i++) {
    for (const base of bases) await base.update()
    if (await done()) return
    await sleep(100)
  }
  throw new Error('timed out')
}

function show (text, ok) {
  results.push(ok)
  console.log(`${ok ? 'ok    ' : 'NOT ok'} ${text}`)
}

function sleep (ms) { return new Promise(resolve => setTimeout(resolve, ms)) }
function short (buffer) { return b4a.toString(buffer, 'hex').slice(0, 8) }
function on_done () {
  fs.rmSync(dir, { recursive: true, force: true })
  process.exit(results.length && results.every(ok => ok) ? 0 : 1)
}
function on_error (err) {
  fs.rmSync(dir, { recursive: true, force: true })
  console.log('FAILED', err)
  process.exit(1)
}
