# sdb.disk, a first sketch (proposal, the folder view is built)

u said STATE gets refactored for the vault, and every module and instance gets its own disk with a real disk api, a list that streams, reading and writing at an offset, batch, and a watch on paths. this compares what hyperdrive and our autodisk give today and sketches how `sdb.disk` could look. the folder view with the calls below is built as the `sdb-disk` module (in the pull request that moves the vault modules into the datashell repo, with its README and numbers), the pull request writes further down are not

## what plain hyperdrive 13 already has

checked on hyperdrive 13.3.4 (our version)

- `list(folder)` is a stream and gives only that folder
- `createReadStream(path, { start, length })` reads part of a file
- `batch()` collects puts and dels, nothing shows up before `flush()`
- `watch(folder)` fires when something in that folder changes
- there is no write at an offset. changing 2 bytes with `put` writes the whole file again as a new blob

## what our autodisk has today

- `put`, `get`, `list(folder)` (an array, not a stream), `del`, `entry`, `exists`, `download`, the writer and reader calls and `on('update')` ([autodisk README](../lib/node_modules/autodisk/README.md))
- inside it is a real hyperdrive, built as an autobase view, so the reading calls above are passed through (`list` streamed, `createReadStream`), tried in `sdb-disk`
- writing is different. a `put` is an autobase node with the whole file, `apply` writes it into the drive. a batch is many nodes in one append (`autodisk.batch`, built), not hyperdrives `batch()`
- **that should change** (serapath, 9 Dec). a node should be short, a command like a hyperdrive operation or a batch, with an immutable link (a hypercore-archive pin) to a real hyperdrive that holds the file. `apply` replicates that hyperdrive and copies it into the disk. so the writer doesnt write the file, it opens a pull request with the pin, and `apply` may merge it. a smarter `apply` keeps the request in another view first, others append an LGTM that points at it, and only with quorum signatures does it pull the files in. not built

## how sdb.disk could look

the calls follow hyperdrive exactly, maybe not all of them at first but 1:1 in the end (serapath, 9 Dec), so any module built on a hyperdrive works in an app

```js
const disk = sdb.disk // a folder of the apps one autodisk for this module or instance, sdb_disk(app_disk, 'module/instance')

for await (const entry of disk.list('/posts')) {}           // streams
const part = disk.createReadStream('/video.mp4', { start, length })

const batch = disk.batch()                                  // one append for all of it
await batch.put('/posts/1.json', post)
await batch.del('/drafts/1.json')
await batch.flush()

disk.watch('/posts', on_change) // only that path, all changes of one tick together
function on_change (changes) {}
```

- everything is async. reads that have to stay sync can only come from something loaded before
- the names are the hyperdrive ones, not the localdb ones

## open questions

- writing into the middle of a file, hyperdrive cant. backlog (serapath, 9 Dec), a write is a pull request with a pin anyway, and diffs as blocks that link older ones are a later optimization
- one autodisk per app with a folder per module and instance, decided (serapath, 9 Dec). the measure that backs it is `sdb-disk.bench.js` (`npm run bench` in the `sdb-disk` module), with 100 components it is 9 cores and 98ms to reopen against 900 cores and 871ms for one disk per component. the first measure of that on 24 Oct (older versions) was 4 cores and 28ms against 400 cores and 305ms. an `sdb.disk` can still get an autodisk of its own later and the changes of its files get copied over, how isnt designed
- how watch puts the changes of one tick together, built as u said, the first write schedules a microtask and everything changed before it runs goes out together. hyperdrives own `watch` is an async iterator of `[current, previous]`, that has to work too (and `disk.on(onbatch)` to pause), not built
