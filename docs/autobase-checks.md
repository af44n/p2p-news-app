# autobase checks, what they show and what they mean

u said every test should be a file with resutls and what they mean, so we build up a common understanding and basim and others can build on it. so here are all the checks behind what i told u in the worklog-43 44 and 45 threads. each script prints `ok` or `NOT ok` per claim with the values it saw, and exits with 1 if something isnt ok.. the comments at the top of each script explian the claim and where in the autobase / hypercore code it comes from.

all run on the versions we had then (autobase 6.5.13, hypercore 10.38.2, corestore 6.18.4, rerun on the latest ones since, see below), ran mutliple times same result each time, **plain autobase** means a small list view, not our vault code. **ours** means our real modules. **code** means i only read it in the code, no script.

**rerun on the latest modules (autobase 7, hypercore 11, corestore 7) on 17 nov:** `vault-bee-check` (ported), `pinning-check` (ported 18 nov), `fork-check`, `view-history-check`, `pin-check`, `indexer-offline-check`, `pin-hang-check` and `old-audit-check` (ported 19 nov), `empty-block-check` (node and bare) and `master-core-check` pass, so every check runs on 7 now. where 7 differs it says so in the section

## fork is always 0

`node docs/fork-check.js` 

- the fork is part of what the indexers sign (`treeSignable(manifestHash, treeHash, length, fork)` in hypercore `lib/caps.js`). the same signture verifies for fork 0 and fails if only the fork is changed to 1. so u were right, about that
- the number itself comes from the core tho,, a normal single writer core truncates, goes to fork 1 and signs that fine
- the fork isnt in the tree hash tho, only in what gets signed. a core with the same 3 blocks on fork 0 and on fork 1 has the same hash at 3 and another signature, the fork 0 signature fails for the fork 1 tree. a different 3rd block gives another hash (the control). `hash()` is `crypto.tree(this.roots)` in hypercore `lib/merkle-tree.js`, and its been like that since the fork came in with hypercore 10 (10.0.0, aug 2022, `signable()` is `treeSignable(hash, this.length, this.fork)` there). hypercore 9 had no fork number at all (added 23 nov, ran 3 times)
- the signed core of an autobase view has no keypair (2 signers quorum 2), so truncatng it gives `SESSION_NOT_WRITABLE`, and autobase only ever appends to it
- when autobase reorders only the in memory view forks (went to 1 and 2), the signed view and system cores stayed 0

on autobase 7 its the same for whats signed. the view is one hypercore now, its own state only has the signed blocks and stays on fork 0, the signature fails for fork 1 too. `base.view` is autobase's session over it, that one forks on every reorder and differently on each device (a 2, b 3), thats the fork i saw in the pinning check. truncating the session from code that has `base.view` works, the signed part stays as it is

so always 0, just that the "never" comes from nobody being able to truncate the signed core, not from a 0 in the code. autobase 7 has a real fork feature (`host.fork(indexers, system)`), that one isnt in this check (the recovery checks in the latest modules repo used it)

## when indexedLength and signedLength move forward

`node docs/index-sign-check.js` (plain autobase 7, 2 indexers, ran 5 times, all ok)

- both are lengths of the system core. on every sample on both devices signedLength <= indexedLength <= length, and neither ever went down
- indexedLength is how far this device sees the order as final, from the indexers writes it has. b offline, a wrote 5 alone, none of them got indexed (2 indexers, a needs b to link them)
- signedLength is how far more than half of the indexers signed. autobase only signs up to its own indexedLength (`maybeSigned` in `lib/apply-state.js`)
- after both wrote offline and autobase reordered, the system core up to every indexedLength seen before had the same hash, the part above it changed on both devices. so up to indexedLength the order is final for that device, signedLength is what others can check with the signatures
- the system core always keeps a short unsigned end (a indexed 32, signed 30, length 34 while the view was fully signed), the acks that get things signed are system blocks too. so wait for the view to be signed, not the system core

## a view core of another autobase as a writer

`node docs/view-as-writer-check.js` (plain autobase 7, ran 3 times, all ok), for serapaths question if each users view could be an input of a shared autobase

- a shared base s can add the view core of a users base u as a writer, its in s's system like any writer
- but nothing u writes ever reaches s's view. s gets the blocks of that core, but autobase freezes that writer and reads 0 nodes from it, with no error and no warning. a writer core has to hold autobase's own nodes (each says which heads it links), a view core holds what u's apply wrote
- s keeps working for its own writers
- on top, a views key changes when the users indexers change (pin check), so the key s added would go stale after a device change or recovery
- so not as is. something that turns a users view into autobase nodes, or a stable per user key like the master core, would be needed (not checked)

## the first steps of an autobase

`node docs/autobase-steps-check.js` (plain autobase 7, 2 devices, ran 5 times, all ok), behind the first chapters of [autobase-model.md](autobase-model.md)

- the autobase key is the key of the first devices own writer core, the system core and the view have their own keys
- the first device is an indexer from the start, 1 indexer in the system core
- an append is one block in the devices writer core, `{ version, node: { heads, value }, checkpoint, digest, optimistic, trace }`, and apply put the value into the view
- heads only list the newest nodes that nothing else links already. a's node written after a applied b's b1 had only a's own last node as head in 3 of 5 runs, only b's node in 1 and both in 1, following the heads back reached b1 every time. an older version of the check looked at b's next node after b's view had a's entry, and in 1 of 3 runs that node didnt have it in its past, not explained
- acks are blocks with no value that link what that indexer has seen

## a removed indexer rewrites its own input core

`node docs/removed-indexer-check.js` (plain autobase 7, ran 5 times, all ok), for serapaths question if a removed indexer that signs invalid blocks and destroys its local core can stop new peers from catching up since genesis

- a and b are indexers, both write, a removes b and writes more alone. then b truncates its own input core to 1 and appends 4 junk blocks with its key (fork 1), so its honest blocks are gone on b, and b meets a again
- a keeps its signed view. but a's copy of b's input core goes to fork 1 too and the honest blocks arent stored on a anymore. for hypercore a higher fork signed by the cores key is a normal truncate (`data.fork > this.core.state.fork` in `lib/replicator.js`), it only calls it a conflict when 2 signatures exist for the same length on the same fork (`checkConflict` in `lib/core.js`)
- a new peer that fast forwards (the default) gets the same view as a, it starts from what is signed and doesnt need b's old blocks
- a new peer with `fastForward: false`, that applies every node from the start, gets stuck at 1 entry with signed length 0. also when it only talks to a, cuz a doesnt have the honest blocks either. no error, no warning
- control in the same script, b doesnt rewrite. a keeps b's input core on fork 0 and all 3 new peers get the same view as a

so a writer thats gone can still break replaying from genesis, the signed state is what stays. the signed view and system cores b cant rewrite alone, they need a quorum (`Math.min(signers.length, (signers.length >> 1) + 1)` in autobase `lib/store.js`, 2 of 2 here), only cores where it was the only signer (not checked). keeping old forks of a core and replicating them (serapaths hypercore-archive idea) would keep b's fork 0 blocks around, not checked either

## a writer signs the same lengths again on fork 0

`node docs/same-fork-check.js` (plain autobase 7.28.2, hypercore 11.40.3), for the question if a peer can sign an existing length on fork 0 again

- a and b both write. b truncates its own core with `{ fork: 0 }` and writes other blocks over it, a bit longer than before. the fork stays 0 but the hash at the old length is different, so the same lengths are signed twice. then 2 new peers show up that talk to b first and to a a bit later, h fast forwards and g doesnt
- a keeps its view and can still write
- if a removed b before, g gets stuck every time. h mostly gets a's view, but sometimes it gets stuck too (why is below)
- if b wasnt removed yet (like a stolen phone), h and g both get stuck, so fast forward doesnt help there
- when b doesnt rewrite anything both get a's view
- hypercore often logs a conflict in between, sometimes on b's own core too. autobase never throws or warns

why h sometimes gets stuck when b was removed. it depends on which system core h is on when it meets a. every time the indexers change the system core gets a new key, here first only a signs it, then a and b, then only a again after the remove
- when it works, h didnt apply anything yet while it only talked to b, so its still on the first system core where a alone signs. a's newest node points to a's newest system core, so h jumps there right away (`_checkSystemUpgrade` in `lib/apply-state.js`)
- when its stuck, h already applied a0 and moved to the a and b system core, where both have to sign. `maybeSigned` sorts the indexers checkpoints, and when all of them have to sign it looks at the lowest one, thats b's. h only has b's rewritten blocks, they dont decode as autobase nodes and the error gets swallowed, so b's checkpoint stays empty and it never even checks for a new system core
- the normal fast forward only starts when the signed system core is far enough ahead (`DEFAULT_MIN_FF` in `lib/fast-forward.js`), and thats only checked at open, after a reboot, after a fast forward, or when apply asks for one (`host.preferFastForward()`, this check doesnt). h wasnt far enough behind at that point. applying doesnt work either, the next nodes are b's, so h just sits at a0
- to be sure i poked a stuck h. calling `_checkSystemUpgrade()` as it is did nothing, letting a's checkpoint count alone made h catch up right away
- why h sometimes gets to the a and b core before it meets a and sometimes not i didnt look into

## an old copy of the first device

`node docs/ff-hijack-check.js` (plain autobase 7.28.2, hypercore 11.40.3), for the question if someone can make a new peer trust indexers that never got there the right way

- a is the first device, a copy of its storage is kept from when it was alone (an old backup, a sold laptop). then a adds b and c, everyone writes, b and c remove a. the attacker opens the old copy with corestore's `allowBackup`, there a is still the only indexer, so it adds its own device f and writes its own entries, all signed fine by a and f
- a new peer only knows the base key, and the base key is a's key. autobase makes the device with that key the first indexer (`bootstrap()` in `lib/apply-state.js`), so the new peer asks a's newest block which system core comes next (`_checkSystemUpgrade`, the checkpoint is read from the newest block) and one vote is enough
- a new peer that only talks to the attacker gets told to jump to the attackers system core and ends up with its view. with `fastForward: false` too, back then a was allowed to add f. a peer that only talks to b and c gets the real view
- nothing is forged here, its an old state where the attacker alone had enough votes. removing a later doesnt help new peers
- a peer that met the attacker first and an honest device after keeps the fake view. the honest device sees 2 signed versions of a's core for the same length and freezes its copy (`checkConflict` in hypercore `lib/core.js`). a frozen copy still tells its length but hands out no blocks (`isActive()` in `lib/replicator.js`)
- honest devices dont pass that on to each other, they have the same version so theres no conflict for them. while one honest device isnt frozen new peers still get in through it, once all are frozen a new peer gets nothing. b and c keep their own view the whole time
- the freeze goes away by itself. once nobody uses the copy for a bit corestore closes it (idle cores get gc'd), and when it opens again its not frozen anymore, the flag is saved but not read back when a core opens (`parseHeader` in `lib/core.js`). a peer that saw the fake version can do it again any time
- only tried with the first device, not with other old states where someone had enough votes

## a fork in the past and pinned links

`node docs/fork-pin-check.js` (plain autobase 7.28.2), the same old copy of the first device. both branches keep the same autobase key and both stay on fork 0, each gets its own signed view core. a pin (length + tree hash, like `pin()`) made after the split only matches the real branch, the fake one has another hash at that length. a pin made before the split matches both, the tree hash only covers the data and both branches have the same blocks there. so a link can tell the branches apart only when its newer than the split, and it has to come from someone u trust

## what a prologue proves, and new fields in a manifest

`node docs/prologue-check.js` (hypercore 11.40.3, autobase 7.28.2)

- a new core with another signer and `{ hash, length }` of an old core as prologue gets the old blocks (`copyPrologue`), with a wrong hash the copy is refused ("Prologue does not match source"). so the prologue proves the data, the old key isnt needed for that
- manifest version 2 has `linked`, a list of core keys. a fresh peer replicates a core with a key in there and reads it. autobase only fills it after `host.fork()`, a normal system core is version 1 without it (`_createSystemManifest` in autobase `lib/store.js`)
- everything in the manifest is part of the key, so adding something gives the core another key
- a field hypercore doesnt know yet decodes without an error and gets dropped, then the key check fails (`isValidManifest` in `lib/verifier.js`, used when a manifest comes in), so a peer would refuse that core. only the check function was tried, not a real peer on a newer version. a manifest version above 3 doesnt decode at all

## what host.fork() does, and what goes into `linked`

`node docs/host-fork-check.js` (plain autobase 7.28.2). `host.fork(indexers, system)` is called inside apply, autobase only takes it when `system` is the current system core, its indexed that far and every new indexer is an active writer (`validateFork` in `lib/apply-state.js`). then the base switches to that indexer set right away, without an add or remove, and gets a new system core and a new encryption core. the new system core has a prologue and the key of the new encryption core in `linked`, not the old system core. its not in autobase's readme

## what happens to the view and system cores over time

`node docs/view-history-check.js` 

- when b becomes an indexer the view and system cores get new keys, but the lenght doesnt start at 0. the new view core starts with a prologue of length 4 (it was at 3), the system core with 15 (it was at 8), and the hash at the old lengths is the same on the new cores. on autobase 7 the same, the view prologue is 3 (it was at 3) and the system 12 (it was at 7)
- the prologue is `{ hash, length }`, and the hash is the tree hash of the data at that length. its not the old key; (a core key is the hash of its manifest, so its not the old manifest either). nothing in the new core points to the old key
- `getIndexedInfo(length)` and `system.checkout(length)` work exactly where system block `length - 1` is the `info` entry (autobase writes a few member entries and then one info entry on every flush), everwhere else they throw. i didnt find a field pointing back to the previous info entry, but jumping back to the last info entry always works
- someone with their own keypair can make a core with another cores prologue, copy its first 3 blocks and append their own. new key, same hash at 3. so a prologue only proves "my start is that data", not "im the real continuaton", only the autobase key and its indexers say that

## pin() links after an indexer change

`bare docs/pin-check.js` (ours, packs + autodisk + autobee, 2 devices)

- a pins a pack alone (`dat://2.0.<autobase key>.<hash>`), then b becomes an indexer and the db view gets a new key with a prologue of length 4 (on autobase 7 of length 2, the pinned length)
- the old link still works on a and on b, (b never saw the old view key). open the disk by the autobase key from the link, take its current signed db core, the hash at length 2 matches the link, checkout(2) runs the old code, latest runs the new code
- the hash at another length doesnt match the link

so u dont have to go through old manfiests to find the length, a new view core keeps the old history. what this doesnt cover is that the link doesnt say which view (fine as long as packs only pins the db view) and true forks with 2 branches at the same length. both go into the dat:// links task

## allowPatch

**code**, no script yet. when hypercore checks a multisig signature it uses `generateUpgrade` + `verifyUpgrade` (`_verifyMulti` in hypercore `lib/verifier.js`), so an indexer that signed a longer length still counts, the patch proves the checked length is the start of what it signed. autobase does the same when it colects signatures, it also takes a checkpoint thats longer than the length its signing (`getSignatures` in autobase `lib/signer.js`)

## 2 indexers and one of them offline

`node docs/indexer-offline-check.js` 

- a and b are indexers and thats signed (view core with 2 signers, quorum 2), then b goes offline
- a adds c as an indexer. c already thinks its an indexer and can write, a has 11 entries in its view, but the signed length stays at 1 and the signed indexer list at 2 for the whole 10 secnods
- when b is back, c becomes the 3rd signed indexer and signing goes on (17 of 18)

on autobase 7 the same, only that c.isIndexer stays false while b is away (it only turns true once c is in the indexers autobase applied, `_setLocalIndexer` in autobase index.js), c can still write, and the signed view length was 0 there instead of 1

so with 2 indexers adding a 3rd needs both of them,, and if one is gone for good the one left cant fix it alone. also good to know for recovery, `isIndexer` and `writable` on a device dont mean its signed yet. autobase 6.5.13 has no optimistic writes

## newest entries stay unsigned with 2 devices (pin() hang)

`bare docs/pin-hang-check.js` (ours, autodisk, 2 devices)

- b becomes an indexer, both write 4 times, then it waits like `pin()` does for 30 seconds without writing anything else. the signed db core stays at 4 of 9, so `pin()` would still be wating

the cause is our own wait, `pin()` waits till the signed length reaches the current length, and on autobase 6 the newest entry only got signed once something newer came in (acking more didnt help, checked 19 oct)

on autobase 7 the same check gets everything signed within 3 to 5 seconds without more writes (9 of 9, also when a writes last), so its flipped and says `ok` when `pin()` would finish. not explained yet, in `pin-check` a writing small files alone sometimes got nothing new signed for 40s, with a and b taking turns it was signed right away

## old audit logs after the auditcore change

`node docs/old-audit-check.js` (ours, the old auditcore is loaded from git, the commit before `17891e3`)

- the old auditcore writes 3 entries, the new one opens the same storgae and shows 0, new entries show up fine
- the 3 old entries are still there, in the devices own input core

on autobase 7 the new auditcore shows 0 too and the 3 entries are still in the input core. the old auditcore cant even show its own entries there, they were a plain js array in the view, and autobase 7 calls `open` more than once (for `base.view` and for apply, `index.js:205` and `lib/apply-state.js:440`), so apply pushes into another object than `base.view`. checked with a small script, open ran 3 times

thats what i meant with, "old local vaults lose their old log entries". i think its cuz autobase already applied those entries once and doesnt run apply again for them, nothing is released, so no migration

## the vault bee is the same on every device

`node docs/vault-bee-check.js` (ours, autobee, 2 devices)

- both write at the same time, then both have the same bee key, length, signed hash and values, and the bee is a view autobase knows about. remove_writer still works
- with the autobee from before `77fa37d` the same check fails, diffrent keys and lengths (7 and 9) with the same values, thats the bug from the worklog-43 thread
- ported to autobase 7 (views are hypercores with `signedLength` now) and the vault base (the bee + the audit log in one autobase), all 5 still ok
## reading back an empty block on bare

`bare docs/empty-block-check.js` and `node docs/empty-block-check.js` (corestore 6 + random-access-file 4.1.2, the bug basim found)

- on node it works. on bare reading back an empty block throws `process is not defined`, and after that the store doesnt even close, bare just exits
- random-access-file uses the global `process.nextTick` for empty reads and bare has no global `process`. 4.1.2 is the latest and its github master still has it, so `package.json#overrides` cant fix it without a fork
- our code does `const process = require('bare-process')`, but thats only a local variable in that file, so it doesnt help random-access-file. tried it, with that and also with `local-storage-shim` loaded first like `lib/run.js` does, `globalThis.process` is still `undefined` and the empty block still throws. nothing in the repo or node_modules sets the global (only tried the start of the cli, not the whole thing)
- 2 ways to fix it, both tried on bare
  - `require('bare-process/global')` at the start of the cli (`lib/run.js`), thats just `global.process = require('bare-process')`. then the empty block reads back fine, no patch needed, and basim can do the same in his entry. but then `process` is a global for all code, also app code, not sure thats ok with the caps idea
  - or patch random-access-file, that one line changed to `queueMicrotask(() => readEmpty(req))`, then all 3 steps pass on bare too (tried it on a copy) and nothing becomes global
- neither is in the repo yet, so this check fails on bare till one of them is. which one do u prefer?