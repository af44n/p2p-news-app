// can 2 browser devices pair through the relay without patching blind-pairing? both devices here use the same relay
// client as the browser (custodial: false), on a local testnet with a local relay, nothing public
// run with: node docs/blind-pairing-rtt-check.js
// 1. without anything, blind-pairing never picks a peer, so pairing never starts
// 2. with give_rtt from identity-networking (rtt 0 on a relayed stream) they pair
// 3. a relayed connection runs over the relay's own stream, which has no rtt
// 4. blind-pairing's closestPeers on its own: it takes the last peer, not the closest, and nothing when rtt is missing
const fs = require('fs')
const createTestnet = require('hyperdht/testnet.js')
const Hyperswarm = require('hyperswarm')
const DHT = require('@hyperswarm/dht-relay')
const { relay } = require('@hyperswarm/dht-relay')
const Stream = require('@hyperswarm/dht-relay/ws')
const { WebSocketServer, WebSocket } = require('ws')
const crypto = require('hypercore-crypto')
const BlindPairing = require('blind-pairing')

const results = []
const closers = []
main().then(done, err => { console.error(err); done() })

async function main () {
  const testnet = await step(createTestnet(4), 30000, 'testnet')
  closers.push(() => testnet.destroy())
  const server = new WebSocketServer({ port: 0 })
  server.on('connection', socket => relay(testnet.nodes[0], new Stream(false, socket)))
  closers.push(() => server.close())
  await new Promise(resolve => server.once('listening', resolve))
  const url = 'ws://127.0.0.1:' + server.address().port
  const without = await pair(url, false)
  show('1. without give_rtt pairing through the relay never starts', without.result === 'not paired', without.result)
  const with_rtt = await pair(url, true)
  show('2. with give_rtt they pair', with_rtt.result === 'paired', with_rtt.result)
  show('3. a relayed connection runs over the relay stream, without rtt', /^Stream rtt=undefined/.test(without.raw), without.raw)
  const closest_peers = closest_peers_of_blind_pairing()
  const ch = (name, raw) => ({ name, _mux: { stream: { rawStream: raw } } })
  show('4. closestPeers takes the last peer, not the closest (rtt 5 and 50)', pick(closest_peers, [ch('rtt 5', { rtt: 5 }), ch('rtt 50', { rtt: 50 })]) === 'rtt 50')
  show('   and nothing when rtt is missing', pick(closest_peers, [ch('relayed', {})]) === null)
}

async function pair (url, with_rtt) {
  const key = crypto.randomBytes(32)
  const { invite, publicKey, discoveryKey } = BlindPairing.createInvite(key)
  const member_pairing = new BlindPairing(swarm(url))
  closers.push(() => member_pairing.close())
  const member = member_pairing.addMember({ discoveryKey, onadd: request => { request.open(publicKey); request.confirm({ key }) } })
  await step(member.ready(), 20000, 'member ready')
  member.announce()
  // the candidate joins the topic once when it opens, so the members join has to be announced before
  await step(member.ref.discovery.flushed(), 20000, 'member announced')
  const candidate_swarm = swarm(url)
  const raw = []
  candidate_swarm.on('connection', socket => raw.push((socket.rawStream ? socket.rawStream.constructor.name : 'none') + ' rtt=' + (socket.rawStream && socket.rawStream.rtt)))
  if (with_rtt) candidate_swarm.on('connection', give_rtt)
  const candidate_pairing = new BlindPairing(candidate_swarm)
  closers.push(() => candidate_pairing.close())
  const paired = new Promise(resolve => candidate_pairing.addCandidate({ invite, userData: crypto.randomBytes(32), onadd: () => resolve('paired') }))
  const result = await step(paired, 15000, 'pairing').catch(() => 'not paired')
  return { result, raw: raw.join(', ') }
}

// the same line as give_rtt in lib/node_modules/identity-networking/identity-networking.js
function give_rtt (socket) {
  if (socket.rawStream && socket.rawStream.rtt === undefined) socket.rawStream.rtt = 0
}

// the relay client has to be made right after new WebSocket, made after its open event it never gets the relays answers
function swarm (url) {
  const s = new Hyperswarm({ dht: new DHT(new Stream(true, new WebSocket(url)), { custodial: false }) })
  s.on('connection', socket => socket.on('error', () => {}))
  closers.push(() => s.destroy())
  return s
}

// Candidate isnt exported, so its closestPeers is built from the source text
function closest_peers_of_blind_pairing () {
  const src = fs.readFileSync(require.resolve('blind-pairing'), 'utf8')
  const start = src.indexOf('  * closestPeers () {')
  const body = src.slice(start, src.indexOf('\n  }\n', start) + 4).replace('* closestPeers ()', 'function * closestPeers ()')
  return new Function(`return (${body.trim()})`)()
}

function pick (closest_peers, channels) {
  const next = closest_peers.call({ paired: false, visited: new Set(), ref: { channels } }).next()
  return next.done ? null : next.value.name
}

// every step has a time cap, so the check fails instead of hanging
function step (promise, ms, label) {
  let timer
  const cap = new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout: ' + label)), ms) })
  return Promise.race([promise, cap]).finally(() => clearTimeout(timer))
}

function show (text, ok, detail = '') {
  results.push(ok)
  console.log(`${ok ? 'ok    ' : 'NOT ok'} ${text}${detail ? ' (' + detail + ')' : ''}`)
}

async function done () {
  for (const close of closers.reverse()) await Promise.race([Promise.resolve().then(close).catch(() => {}), new Promise(resolve => setTimeout(resolve, 3000))])
  process.exit(results.length && results.every(Boolean) ? 0 : 1)
}
