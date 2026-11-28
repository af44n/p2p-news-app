// what a prologue proves, and what happens when a manifest gets a field older peers dont know. hypercore 11 + autobase 7
// run with: node docs/prologue-check.js
// the key of a core is the hash of its whole manifest, so anything we put in there changes the key. a peer checks a
// manifest it gets by encoding what it understood and comparing that with the key

const path = require('path')
const os = require('os')
const fs = require('fs')
const Corestore = require('corestore')
const Autobase = require('autobase')
const Hypercore = require('hypercore')
const crypto = require('hypercore-crypto')
const c = require('compact-encoding')
const b4a = require('b4a')
const messages = require('hypercore/lib/messages.js')
const caps = require('hypercore/lib/caps.js')
const Verifier = require('hypercore/lib/verifier.js')

const results = []
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prologue-check-'))
main().then(on_done, on_error)

async function main () {
  console.log(`hypercore ${require('hypercore/package.json').version}, autobase ${require('autobase/package.json').version}`)
  const key_pair = crypto.keyPair()
  const signers = [{ signature: 'ed25519', publicKey: key_pair.publicKey }]
  const old_key = crypto.randomBytes(32) // stands in for the core this one continues
  const prologue = { hash: crypto.randomBytes(32), length: 3 }
  const plain = Verifier.createManifest({ version: 2, signers, prologue: { ...prologue } })
  const plain_again = Verifier.createManifest({ version: 2, signers, prologue: { ...prologue } })
  const with_old = Verifier.createManifest({ version: 2, signers, prologue: { ...prologue }, linked: [old_key] })
  show('1. control, the same manifest twice gives the same key', b4a.equals(Hypercore.key(plain), Hypercore.key(plain_again)))
  show('2. an old key in the linked field gives the core another key', !b4a.equals(Hypercore.key(plain), Hypercore.key(with_old)))

  const store_a = new Corestore(path.join(dir, 'a'))
  const store_b = new Corestore(path.join(dir, 'b'))
  const writer = store_a.get({ keyPair: key_pair, manifest: Verifier.createManifest({ version: 2, signers, linked: [old_key] }) })
  await writer.ready()
  await writer.append(['x', 'y'])
  const reader = store_b.get({ key: writer.key })
  await reader.ready()
  const link = connect(store_a, store_b)
  const block = await reader.get(1, { timeout: 10000 }).catch(err => 'error ' + err.message)
  const linked = reader.manifest && reader.manifest.linked
  show(`3. a fresh peer replicates it, reads "${block}" and sees the old key in linked`, String(block) === 'y' && !!linked && b4a.equals(linked[0], old_key))
  destroy(link)

  // a field todays hypercore doesnt know, a new flag bit and more bytes at the end
  const bytes = c.encode(messages.manifest, with_old)
  const future = b4a.concat([bytes, old_key])
  future[1] |= 0b00010000 // the flags byte comes right after the version
  const future_key = crypto.hash(b4a.concat([caps.MANIFEST, future]))
  const decoded = c.decode(messages.manifest, future)
  show('4. it decodes without an error and the new field is just dropped', decoded.version === 2)
  show('5. but then the key check fails, so the core gets refused', !Verifier.isValidManifest(future_key, decoded))
  show('6. control, the same check with only the known fields passes', Verifier.isValidManifest(Hypercore.key(with_old), c.decode(messages.manifest, bytes)))
  const v4 = b4a.from(bytes)
  v4[0] = 4
  const err = await Promise.resolve().then(() => c.decode(messages.manifest, v4)).then(() => null, e => e.message)
  show(`7. a manifest version 4 doesnt decode at all (${err})`, !!err)

  // the prologue proves data, a core with another signer starts with the old blocks if the hash fits
  const src = store_a.get({ name: 'src' })
  await src.ready()
  await src.append(['p', 'q', 'r'])
  const good = await prologue_core(store_a, { hash: await src.treeHash(3), length: 3 })
  const copied = await good.core.copyPrologue(src.state).then(() => true, e => e.message)
  const last = copied === true ? String(await good.get(2)) : null
  show(`8. a new core with the old hash + length as prologue gets the old blocks (${last}), with another key`, copied === true && good.length === 3 && last === 'r' && !b4a.equals(good.key, src.key))
  const bad = await prologue_core(store_a, { hash: crypto.randomBytes(32), length: 3 })
  const refused = await bad.core.copyPrologue(src.state).then(() => 'copied', e => e.message)
  show(`9. control, a wrong hash in the prologue refuses the copy (${refused})`, refused !== 'copied' && bad.length === 0)

  // autobase only uses linked after host.fork()
  const opts = { valueEncoding: 'json', apply, open: store => store.get('v', { valueEncoding: 'json' }), ackInterval: 50 }
  const store_1 = new Corestore(path.join(dir, 'base1'))
  const store_2 = new Corestore(path.join(dir, 'base2'))
  const base = new Autobase(store_1, null, opts)
  await base.ready()
  const other = new Autobase(store_2, base.key, opts)
  await other.ready()
  const base_link = connect(store_1, store_2)
  await base.append({ add: hex(other.local.key) })
  await wait_for(() => other.isIndexer, [base, other])
  await base.append('x')
  await other.append('y')
  await wait_for(() => base.view.signedLength >= 2, [base, other], true)
  const before = base.core.manifest
  show(`10. a normal system core with 2 indexers has manifest version ${before.version} and nothing in linked`, before.version === 1 && !before.linked && base.system.indexers.length === 2)
  await base.append({ fork: { indexers: [hex(base.local.key)], system: { key: hex(base.system.core.key), length: base.indexedLength } } })
  await wait_for(() => base.core.manifest.version >= 2, [base])
  const after = base.core.manifest
  show(`11. after host.fork() the system core has manifest version ${after.version} and ${after.linked ? after.linked.length : 0} key in linked`, after.version >= 2 && !!after.linked && after.linked.length === 1)
  destroy(base_link)
  for (const thing of [base, other, src, good, bad, writer, reader, store_1, store_2, store_a, store_b]) await thing.close()
}

/***************************************
HELPERS
***************************************/
async function prologue_core (store, prologue) {
  const key_pair = crypto.keyPair()
  const core = store.get({ keyPair: key_pair, manifest: { version: 1, signers: [{ signature: 'ed25519', publicKey: key_pair.publicKey }], prologue } })
  await core.ready()
  return core
}

async function apply (nodes, view, host) {
  for (const { value } of nodes) {
    if (value === null) continue
    if (value.add) await host.addWriter(b4a.from(value.add, 'hex'), { indexer: true })
    else if (value.fork) await host.fork(value.fork.indexers.map(k => b4a.from(k, 'hex')), { key: b4a.from(value.fork.system.key, 'hex'), length: value.fork.system.length })
    else await view.append(value)
  }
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
    if (tick && i % 10 === 9) await bases[0].append(null)
    await sleep(50)
  }
  throw new Error('timed out')
}

function show (text, ok) {
  results.push(ok)
  console.log(`${ok ? 'ok    ' : 'NOT ok'} ${text}`)
}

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
