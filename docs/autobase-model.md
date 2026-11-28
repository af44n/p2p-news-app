# how autobase works, step by step

serapath asked for a story of autobase from creating one to appending, replicating, reordering, becoming an indexer and getting removed, so anyone can reason about what it guarantees without running code. this is the start, the first chapters. every step says how we know it, **checked** = one of our check scripts shows it (`node docs/<name>.js`, results in [autobase-checks.md](autobase-checks.md)), **code** = read in autobase 7.28.2 / hypercore 11.40.3, not checked. the words are in the [glossary](glossary.md)

## 1. making a base

a device makes an autobase with a corestore, no key, and 2 functions. `open(store)` makes the views, `apply(nodes, view, host)` turns entries into the view

```js
const base = new Autobase(store, null, {
  open: store => store.get('log', { valueEncoding: 'json' }), // the view, a hypercore
  async apply (nodes, view, host) {
    for (const node of nodes) await view.append(node.value)   // the same on every device
  }
})
```

- the device gets its own hypercore, its writer core (`base.local`). only it can sign that core
- the key of the whole autobase is the key of that first writer core. the system core and the view have keys of their own
- this first device is an indexer right away, the system core says so (1 indexer)

<details><summary>how we know</summary>

**checked** `autobase-steps-check.js` 1 and 2. `this.key = result.bootstrap.key` in autobase `index.js`, the local core is `store.get({ name: 'local' })`

</details>

## 2. appending

`base.append(value)` writes one block into the devices own writer core. the block is a node, `{ version, node: { heads, value }, checkpoint, ... }`. then autobase runs `apply` with it and the value ends up in the view

- `heads` are the links, `{ key, length }` of other nodes. a node only lists the newest nodes that nothing else it has links already, often that is just its own last node. everything older is reached by following them back
- an indexer that has nothing to write still writes a node with no value, an ack (`append(null)`), that only links what it has seen

<details><summary>how we know</summary>

**checked** `autobase-steps-check.js` 3, 4 and 5. ack is `ack()` in autobase `index.js`, it only runs on an indexer

</details>

## 3. a second device

device b opens the same base with the key. the first device adds it from inside `apply` with `host.addWriter(key, { indexer: true })`, so the add is just an entry like any other and every device runs it in the same order

- b can write once that add is applied on b (an optimistic write, `append(value, { optimistic: true })`, can come before, not in the story yet). what b writes goes into b's own writer core, signed by b
- b becoming an indexer changes who signs. the view and the system core get new keys (the signers are part of a core's key) and the new cores start with a prologue, `{ hash, length }` of the old data. the hash at the old lengths is the same, but nothing in the new core points to the old key, the system core at an old length still says which view key it was
- with 2 indexers adding a 3rd needs both of them. if one is gone, the other cant add one alone

<details><summary>how we know</summary>

**checked** `view-history-check.js` (new keys, prologue, same hash), `prologue-check.js` (the prologue proves the data, a new manifest field changes the key), `pinning-check.js` 6 (the system core at an old length still names the old view key), `indexer-offline-check.js` (2 indexers need both for a 3rd). `addWriter` in autobase `lib/apply-calls.js`

</details>

## 4. who goes first

every device runs `apply` on the same nodes in the same order. a node always comes after everything it links. for nodes that dont link each other autobase uses the writer key, nothing else (no time, no weight)

- what is final comes from the indexers. a device sees the order up to `indexedLength` as final, from the indexer nodes it has. it takes more than half of the indexers (`majority` in `lib/consensus.js`), with 2 indexers that means both, so one device alone indexes nothing new. the exact rule in `consensus.js` (it counts acks and then confirmations) isnt in the story yet
- when a node comes in that goes in front of nodes already applied above `indexedLength`, autobase undoes the view in memory and runs `apply` again, a reorder. below `indexedLength` the order never changes again
- the indexers then sign the view and the system core. a core needs `Math.min(n, (n >> 1) + 1)` of the n indexers. `signedLength` <= `indexedLength` <= `length`, and neither goes down
- the signed part is only ever appended to, so its fork stays 0 on every device. `base.view` is autobase's own session over it on that device, that one forks on every reorder and differently per device. a peer that only replicates the view gets the signed part only, fork 0
- the fork isnt in the tree hash, only in what gets signed, so the same blocks have the same hash on every fork

<details><summary>how we know</summary>

**checked** `index-sign-check.js` (signed <= indexed <= length, never down, one device alone indexes nothing with 2 indexers, the order up to indexedLength stays after a reorder), `fork-check.js` (signed cores fork 0, only the session forks, 2b the hash on fork 0 and fork 1). **code** `cmpUnlinked` in autobase `lib/topolist.js` (writer key), `this.majority = (indexers.length >>> 1) + 1` in `lib/consensus.js`, the quorum in `lib/store.js`. readers getting fork 0 from either device was checked with a test outside the repo (21 nov), not in docs yet

</details>

## 5. a removed writer

`host.removeWriter(key)` removes a writer, autobase refuses to remove the last indexer. the removed device still has its key, so it can still sign its own writer core

- if it truncates its own writer core and appends something else (a higher fork), the other device in the check (a) took that truncate, it is valid for hypercore. a's signed view stayed as it was
- a new peer that fast forwards (the default) starts from the signed state and gets the same view. a new peer with `fastForward: false`, that applies every node from the start, gets stuck, the old nodes of that writer are gone everywhere
- the signed view and system cores it cant rewrite alone, they need the quorum (only cores where it was the only signer, not checked)
- it can also truncate with `{ fork: 0 }` and sign other blocks for lengths it signed already. then a new peer with `fastForward: false` that meets it first gets stuck, and sometimes a fast forward one too. while it isnt removed yet both get stuck

<details><summary>how we know</summary>

**checked** `removed-indexer-check.js` (with a control where the writer does nothing), `same-fork-check.js` (the same fork rewrite). **code** "Not allowed to remove the last indexer" in autobase `lib/apply-calls.js`, a higher fork is a reorg in hypercore `lib/replicator.js`, a conflict only on the same fork (`checkConflict` in `lib/core.js`)

</details>

## 6. how the signatures get collected

nobody sends signatures around on their own, they travel inside the nodes

- an indexer signs what is indexed on its device, the system core and every view up to that length, with its own key. those signatures go into its next node (the `checkpoint` of the block) and `digest` says which system core they belong to
- every device reads the newest node of every indexer. once enough of them signed a length (the quorum, with 2 indexers thats both), they all name the same system core and the device indexed that far itself, it puts their signatures together and its view core is signed up to there
- so the view is only signed as far as enough indexers signed it. with 2 indexers and b offline a's newest entries stay unsigned, a doesnt even sign them itself cuz nothing new gets indexed without b
- every signature is for fork 0 (`core.signable(length, 0)`), thats why the signed cores never fork

<details><summary>how we know</summary>

**checked** `autobase-steps-check.js` 6 (both indexers nodes carry signatures, the view is signed no further than both signed), `index-sign-check.js` (one device alone indexes nothing with 2 indexers). **code** `_signViewCore` and where the blocks get their `checkpoint` in autobase `lib/apply-state.js`, `maybeSigned` takes the length enough indexers signed, the view gets them with `verifier.assemble` and `commit`

</details>

## 7. fast forward

- a device that joins late doesnt have to apply every node since the start. it can jump to what the indexers signed, thats fast forward, its on by default (`fastForward: false` turns it off)
- usually it starts in one of 2 ways. when the newest nodes of enough indexers name a newer system core than the one the device is on, it jumps there (`_checkSystemUpgrade`). and at open, after a reboot and after a fast forward, it looks if the signed system core is far enough ahead (`_queueFastForward`). theres also a forced one when a device cant recover its own state, and u can give it a system core key to start from (`fastForward: { key }`)
- the jump only gets used when its at least 16 system blocks ahead of where the device already is (`DEFAULT_MIN_FF`, apply can lower it to 1 with `host.preferFastForward()`, the forced one ignores it). with little data the device sometimes applies everything itself before the jump is ready, then the jump is skipped. the view is the same either way
- it trusts the indexers of the system core its on, not every writer. it opens the signed system core at that length and takes the views listed there, hypercore checks the signatures, and the nodes it jumps over never go through apply on that device
- a new device starts with only the base key, and the device with that key is the first indexer (`bootstrap()` in `lib/apply-state.js`). so whoever has an old copy of the first device can tell new devices what comes next, also after it got removed, see the old copy part in [autobase-checks.md](autobase-checks.md)
- if a fast forward fails autobase waits 5 minutes before it tries again
- it needs the indexers checkpoints. if one of them cant be read anymore (an indexer that rewrote its own core), a device thats already on a system core where that indexer has to sign cant jump, see the same fork part in [autobase-checks.md](autobase-checks.md)

<details><summary>how we know</summary>

**checked** `autobase-steps-check.js` 7 (a late device with a lot to catch up jumps and gets the same view), `removed-indexer-check.js` and `same-fork-check.js` (when it works and when it doesnt), `ff-hijack-check.js` (what a new device trusts). **code** `_queueFastForward`, `_applyFastForward` and `MIN_FF_WAIT` in autobase `index.js`, `DEFAULT_MIN_FF` and `_upgrade` in `lib/fast-forward.js`, `_checkSystemUpgrade` in `lib/apply-state.js`

</details>

## not in the story yet

- what an optimistic write is
- what a new device should trust instead of the first device alone (chapter 7), thats a guarantee in the vault base spec now, [lib/node_modules/vault-base/DESIGN.md](../lib/node_modules/vault-base/DESIGN.md)
- the real fork feature, `host.fork(indexers, system)`, for when the indexers are lost
- the exact rule for when an entry is indexed, acks and confirmations in `lib/consensus.js`
- why pin-check sometimes got nothing new signed for 40s with both devices connected
- in a check b's view already had a's entry but b's next node didnt have it in its past (1 of 3 runs), not explained
