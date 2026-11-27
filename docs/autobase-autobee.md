# autobase and autobee, how they agree on one view

serapath asked how autobase and holepunch's autobee differ in how every device ends up with the same view. **read only** (autobase 7.28.2 in our node_modules, autobee 2.13.6 from npm, 13 nov), the tested parts say so.

## the same in both
- every writer (device) appends to its own hypercore, `apply` turns all of them into the view, the same way on every device
- writers are added and removed in `apply` (`host.addWriter` / `host.removeWriter`), indexers count more than plain writers

## autobase
- the indexers sign the view cores together. a view core's manifest has one signer per indexer and a quorum of a majority, `(n >> 1) + 1` (`_createManifest` in `lib/store.js`)
- what a majority signed is final for everyone, only the part after the signed length can still be reordered
- new indexers make a new manifest, so the view gets a new key (the signers are part of it)
- nodes that dont link each other are put in order by the writer key only, no weight and no time (`cmpUnlinked` in `lib/topolist.js`, read)

## autobee
- no signing by a group. its views report `signedLength = length` "for autobase compat" (`index.js`), a writer core has one signer, the writer itself
- every writer applies on its own and stamps the head it vouches for into its own oplog. a peer fast-forwards onto the heads of writers it trusts, `isTrusted` / `mostRecentTrusted` are options the app gives (README, Fast-forward)
- order comes from the writers weight (indexer 2, plain writer 1, `lib/apply-calls.js`), then a timestamp, then the key (`cmp` in `lib/topo.js`)
- `witness` in autobee is not about finality, its the proof of a writers weight (an approval from a writer that has at least that weight, `lib/witness.js`)
- a new batch is only applied without an undo when it links every current head (`isLinkingAll(node, this.system.heads)` in `prepareBatch`), else its sorted in and can undo and reorder what was there (read)

## finality in autobee (tested)
`docs/autobee-finality-check.js`, autobee 2.13.6 with corestore 7.16.1 in a separate folder, 3 indexers (weight 2 each), ran twice with the same result
- c goes offline and writes z. then a writes x and b writes y after it, so b has seen x. 2 of 3 writers (4 of 6 weight) link x
- when c comes back, a and c both have `start z x y` (b wasnt printed). x moved behind z (same weight, z has the earlier timestamp)
- so a majority, by writers or by weight, is not final in autobee. any writer that hasnt seen x yet can still bring something that goes before it
- the check prints ok / NOT ok now and exits 1 when its claim is wrong. 23 nov, 3 runs on 2.13.6 and 3 on 2.14.0, all ok. without the `start` round c never points to an approval, has weight 0 and z goes after x, then it says NOT ok (the control)
- from the code its final once every writer links it, after that nobody can write something next to it anymore (read, not tested). so 4 of 5 isnt final either, 5 of 5 is
- in autobase a majority of indexers signing it is enough, everything after a signed length can still move but not before it (read, `docs/indexer-offline-check.js` showed it on autobase 6)

## order, weight and time in autobee (tested 21 and 23 nov)
autobee 2.13.6 and 2.14.0 with corestore 7.16.1, plain autobee, writers a b c, same result every time i tried. the clock cases are in `docs/autobee-time-check.js` (they work on 2.15.0 too), the weight 4 / 5 and new writer ones arent in docs yet
- c is offline and writes z, a writes x, b writes y after x, so a and b both link x
  - all weight 2, z written before x. z goes in front of x
  - all weight 2, z written after y. z goes after x, also when c is the initiator
  - c is the initiator with weight 4 (= a + b) or 5, z written after y. z goes in front of x, weight beats time
  - c's clock 1 hour or 1 year behind, z written after y. z goes in front of x and y, the time is the writers own clock
- c online, it saw x and y, clock 1 year behind. z stays after y. a writer links what it has seen and never stamps a node earlier than the newest time it has seen (`Math.max(now, this.system.timestamp)` in `append`)
- so time only decides between nodes that dont link each other, and only after weight. the receiving side only checks for more than 2h in the future (`MAX_FORWARD_TIME_DRIFT` in `lib/writers.js`), not the past (read). so a peer with changed code can put any time on a node and not link the newest ones, then its node goes in front of everything it didnt link if its weight is the same or higher. the normal code already does that when its offline with a slow clock
- a node more than 2h in the future isnt dropped. c with its clock 3h ahead writes z, a and b dont take it and keep working, c's next write waits too and c's own view doesnt show z either. after moving the clock of the whole test 2h on (patched `Date.now`, not a real wait) z and the next one showed up on all 3 in the same order
- the 2h check uses the receivers own clock. with everyone elses clock 3h behind, c's z with the right time waits on a and b, and a's next write p too, cuz a never stamps a node earlier than the newest time it saw. once the clocks are right again both show up everywhere in the same order. a receiver whose clock is ahead would take nodes up to 2h past its own time, that i only read in the code
- a writer that was just added has weight 0 till it writes a node that points to an approval (its `witness`), and the one who added it puts that approval into its own next node (`_collectApprovals` in `append`, `resolveWeight` in `lib/witness.js`). without that round c had weight 0 and z went after x and y, even with its clock 1 year behind. the initiator has its weight from its first node (`bootstrapWeight`, default 2, every device has to pass the same value)
- a writer gives out at most its own weight, c with weight 0 added d and e with weight 0
- a writer d that a adds after a b c all saw x can only write after its add, its write went after x on all 4

## removing writers in autobee (tested 21 and 23 nov)
same setup, c goes offline together with d and e that only talk to c. online, a removes c and b writes after that. offline, c adds d and e, removes a and b, and d and e write once. `docs/autobee-remove-check.js` has the weight 2 cases and the one where c still has weight 0
- removing is one writers `removeWriter`, there is no vote
- c went offline before it pointed to an approval, so c had weight 0. a's remove of c came first no matter who acted first in time, c was removed and all its offline work was gone
- all at weight 2 before c goes offline, c acts first. c's removes come first, a and b are removed, a's remove of c is ignored, d and e get weight 2. same when c is the initiator
- all at weight 2, a acts first. c is removed and its removes of a and b are ignored, c's own nodes arent in the view. but d and e still end up as writers with weight 2 and their writes show up. same when c is the initiator (b had weight 0 there). d and e still count cuz of how autobee applies approvals. c put their approvals into its own nodes ("c: add e" carries d's, "c: remove a" carries e's). `_applyBatch` in autobee index.js adds the approvals of every node to the system (`this.system.addWriter(a.key, ...)`), and the removed check (`system.canApply`) only decides if the user `apply` runs. so c's values are skipped but its approvals still go through. to be sure i patched autobee so the nodes of a removed writer bring no approvals, then d and e stayed unknown on a and b and their writes didnt show up, and the case where c acts first didnt change
- so on 21 nov i said the initiator decides who wins, that was wrong. it goes by weight and then time, the initiator only has its weight from the start. and a device with the same weight can put its remove in front of urs as long as it doesnt link urs

## so
- autobase says whats final with signatures of a majority of indexers
- autobee says whats right by who u trust. its only final for everyone once every writer has seen it, so one writer thats offline for long keeps everything after its last write open
- in both, every device key counts on its own. if 3 persons edit and one has 5 devices, that person outweighs the others in autobase (5 of 7 indexers sign), and in autobee all 7 devices have to have seen something before its final. so a structure shared by persons would count one indexer (or weight) per person, not per device. thats a proposal, not checked
- still open, if something in between (serapaths `autocore` idea) would fit us better than both
