# what STATE and sdb.admin need from the vault

u said the p2p vault has to support datashell.js (mostly STATE.js) with all its features and the admin apis (`sdb.admin`), and that the vault goes in where the localdb dummy is now. so this compares what STATE uses from localdb today with what our vault gives an app, and proposes tasks for whats missing (`.sub`, `.namespace` and a few more). none of the tasks is built, its to discuss with anna and ahmad first

**update after ur review:** the proposed tasks below are replaced. STATE gets refactored for the vault instead of the vault copying localdb. STATE becomes async, `sdb.disk` is an autodisk, `sdb.watch` watches paths, and the names come from the vault, not from localdb. a first sketch is in [sdb-disk.md](sdb-disk.md)

## what STATE uses today

- the root calls `const admin_api = statedb.admin(localdb)` ([example1/page.js#L4](https://github.com/playproject-io/datashell/blob/9d464faca257537d0bb7955a806dcc52274d6a12/web/example1/page.js#L4)), `admin(imported_db = localdb)` then calls `db = imported_db()` ([STATE.js#L774-L786](https://github.com/playproject-io/datashell/blob/9d464faca257537d0bb7955a806dcc52274d6a12/lib/node_modules/STATE.js#L774-L786)). so the vault plugs in by giving admin a function that returns a db with the same methods (u said thats one way but not needed, see the update above)
- localdb is localStorage with a `153/` prefix in front of every key, keys are arrays joined with `/` (`['state', id]` -> `153/state/<id>`). its methods are `add`, `read`, `read_all`, `append`, `push`, `drop`, `length`, `find`, `wash`, `gen_id` ([localdb.js](https://github.com/playproject-io/datashell/blob/9d464faca257537d0bb7955a806dcc52274d6a12/lib/node_modules/localdb.js))
- **every call is synchronous.** STATE calls `db.read` all over the place, and `add`, `gen_id`, `append`, `read_all`, `wash` and `push` too, never with `await`
- STATE doesnt use `length`, `find` and `drop`. `read_all` and `gen_id` go over every key under a prefix. `append` writes many keys at once (the state entries when the root starts). `wash` clears everything, admin does that when the stored `playproject_version` isnt the current one, and `load(snapshot)` (import) does it before it writes the snapshot and reloads the page

## what our vault gives an app today

- the app vault from `create_app_vault` in [lib/datashell.js](../lib/datashell.js) has `vault_put`, `vault_get`, `vault_del` and `vault_watch(key)`, every key gets `<app_instance_id>/` in front. on web the vault runs in the SharedWorker, so every call is a message and a promise
- the vault bee itself ([automap](../lib/node_modules/automap/README.md)) already has `sub(prefix)`, `batch()` (many puts and dels in one autobase append), `create_read_stream(range)` and `watch(range)`, but the app vault doesnt give those to the app
- the app vault also has `store`, the apps own corestore namespace, so an app can already make its own cores

## proposed tasks

1. **`.sub(prefix)` on the app vault.** gives the same object again for keys under `<app_instance_id>/<prefix>/`, with `put`, `get`, `del`, `batch`, `read(range)`, `watch(prefix, fn)` and `sub`. inside its automap's `sub` and `batch`, the worker side gets the matching calls. STATE would use `vault.sub('state')`, a module instance could get its own with `sub(sid)`
2. **a localdb compatible db over a sub.** `const vault_db = await vault.localdb('state')` gives the methods STATE uses (`add`, `read`, `read_all`, `append`, `push`, `wash`, `gen_id`) like localdb, so STATE doesnt change. reads stay synchronous cuz they come from a copy in memory that is loaded once before STATE starts. writes change the copy right away and go to the vault in the background (`append` as one batch), and a `watch` on the sub puts writes from other devices into the copy. then the root does `statedb.admin(() => vault_db)`
3. **`.namespace(name)` on the app vault.** a sub and a corestore namespace together, `{ ...sub(name), store: store.namespace(name) }`, so a module or instance gets its own keys and its own cores (for its `sdb.disk`) with one call. its the `app1_store.namespace('page.js').namespace('disk')` chain from ur snippet, with child modules under the module namespace and not under its disk like anna asked
4. **`clear()` on a sub**, all keys under it deleted in one batch, for `wash`
5. **tell STATE when another device changed something.** with the copy in memory, a write from another device lands in the copy but STATE doesnt know. `watch(prefix, fn)` from the grouped api task can call one of the `statedb.admin.on` callbacks, which one is a question for anna and ahmad

<details><summary>questions for anna and ahmad</summary>

- is a copy in memory ok for STATE (all its state for one app in memory at once), or should STATE become async instead. **u said async, tricks that keep some parts sync are ok**
- the sub separator, automap's `sub` uses `\x00` like hyperbee, our vault records use `/`. localdb keys use `/` too, so i would keep `/` for the app vault. **u said it makes sense**
- `wash` on a version change clears everything today. with a p2p vault that clears it on every device, so i think that belongs to the migration task (fix.json version by version like u said) and not to a wash. **u agreed, and maybe its not called wash**
- STATE keeps the drive files as entries with their `raw` content. later that could be one `sdb.disk` (an autodisk) per instance, that would use 3. **u said yes, and the app facing api changes too (`sdb.drive` -> `sdb.disk`)**
- two devices change the same key, autobase order decides who wins. does STATE need more than that anywhere (i meant when the later write replacing the other isnt enough, like 2 lists that should be merged)

</details>

these are proposals, nothing here is built. once u, anna and ahmad agree they become tasks in #40 under "list what STATE and `sdb.admin` need from the vault"
