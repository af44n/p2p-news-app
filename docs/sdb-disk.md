# sdb.disk, a first sketch (proposal)

u said STATE gets refactored for the vault, and every module and instance gets its own disk with a real disk api, a list that streams, reading and writing at an offset, batch, and a watch on paths. this compares what hyperdrive and our autodisk give today and sketches how `sdb.disk` could look. nothing here is built

## what plain hyperdrive 13 already has

checked on hyperdrive 13.3.4 (our version)

- `list(folder)` is a stream and gives only that folder
- `createReadStream(path, { start, length })` reads part of a file
- `batch()` collects puts and dels, nothing shows up before `flush()`
- `watch(folder)` fires when something in that folder changes
- there is no write at an offset. changing 2 bytes with `put` writes the whole file again as a new blob

## what our autodisk has today

- `put`, `get`, `list(folder)` (an array, not a stream), `del`, `entry`, `exists`, `download`, the writer and reader calls and `on('update')` ([autodisk README](../lib/node_modules/autodisk/README.md))
- inside it is a real hyperdrive, built as an autobase view, so the reading calls above could be passed through. not tried yet
- writing is different. a `put` is an autobase node with the whole file, `apply` writes it into the drive. so a batch on a disk would be many nodes in one append, not hyperdrives `batch()`

## how sdb.disk could look

```js
const disk = sdb.disk // the autodisk of this module or instance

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

- writing into the middle of a file, hyperdrive cant. a file could be split into chunks, or every write is a new blob like now
- one autodisk per instance, or one per app with a folder per module and instance (u said one per app with sub folders in annas thread on 25 nov)
- how watch puts the changes of one tick together
