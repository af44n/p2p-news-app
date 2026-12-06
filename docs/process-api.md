# the datashell process, basims cli and our browser vault

serapath wants the way apps use the datashell process to be the same in the browser and in basims backend. this compares the two as they are now and proposes how to make them the same. **proposal**, nothing changed yet, basim and i need to agree first so we dont build it twice.

## basims cli (flamingo-node `scripts/`, commit `c7c9d9a`, 16 nov)

- `runtime(root)` is the api in one process, `{ pkg, cap, bot }`, each with named actions (`pkg.list`, `pkg.create`, `bot.run` ...)
- `daemon.js` is one process per storage root. it owns the storage, runs the bots, listens on a unix socket (`ds.sock`, pid in `ds.pid`), and exits when no command is connected and no bot runs
- `remote(root)` is the same api over the socket, it starts the daemon if its not up
- messages are one json per line, `{ id, kind, action, args }`, the answer `{ id, result }` or `{ id, error }`, and `{ id, line }` for what a running bot prints

## our browser vault (`lib/vault-worker.js`, see `lib/README.md`)

- the vault worker is the process (a SharedWorker, or a dedicated worker without one). it owns the opfs storage and every tab talks to it over its own port
- the api is the whole identity object. `daemon` (was `remote`) sends `{ ref, path, args }` calls in our `{ head, refs, type, data, meta }` format and gives the page live stand ins for objects that stay in the worker (the vault bee, watchers), and callbacks the worker can await (`on_seed_phrase`)
- on the cli there is no process yet, `lib/datashell.js` opens identity in the same process as the command

## what is different

- shape, basim has a few groups with plain actions, ours is one big object with live objects in it
- messages, `{ id, kind, action, args }` vs our `{ head, refs, type, data, meta }`
- streams, basim streams a bots output as `line` messages, we stream `watch()` through a stand in iterator
- callbacks, basim has none, our pairing and seeding need them (the worker waits for the user)

## proposal

1. one api shape for both, groups of named actions: basims `pkg`, `cap`, `bot`, and ours as `vault` (`put`, `get`, `del`, `watch`), `pair`, `apps`. live objects only where an action needs them (`watch` streams like his `line`)
2. one message format, our `{ head, refs, type, data, meta }`, `type` = `kind.action`, `data` = args, the answer points back with `refs.cause`. his socket.js stays (one json per line), only the fields change
3. on the cli the vault runs inside his daemon as one more group, in the browser the vault worker serves the same groups, so an app gets the same api from `daemon` on both
4. callbacks become actions the other side answers (e.g. the daemon asks `seed.confirm` and the command answers), so the format stays plain json

questions for basim: is the `kind.action` type ok with u, and should the vault group live in runtime.js or in a module the daemon loads?

## the grouped api, how it could look (proposal, 21 and 22 nov)

**proposal**, nothing built. this is what i showed in the worklog-56 thread, changed with what serapath said there (21 nov, 10:31 to 10:54 PM). grouped means the actions are grouped by what they work on (`ds.vault.put`, `ds.devices.invite`) instead of the flat `vault_put`, `create_vault_invite` we have now, it has nothing to do with corestore namespaces. the plan is to build it one group at a time, `vault` first, then `devices`, then `apps`

```js
const daemon = require('daemon')
const ds = await daemon.up()

await ds.vault.put('settings/theme', 'dark')  // now vault_put
const theme = await ds.vault.get('settings/theme') // now vault_get
await ds.vault.del('settings/theme')           // now vault_del

const invite = await ds.devices.invite()       // now create_vault_invite, then verify_vault_pairing / deny_vault_pairing
const devices = await ds.devices.list()        // now get_paired_devices, remove one with remove_device
const apps = await ds.apps.list()              // now list_apps, get_app, open_app
```

watching is a function, not a loop. serapath wasnt a fan of `for await` for it, the code after the loop never runs and the loop body cant be changed later

```js
ds.vault.watch('settings/', on_change)  // subscribe
ds.vault.watch('settings/', on_other)   // the same path with another function switches the listener
ds.vault.watch('settings/')             // no function stops it
// it returns a promise, await it to wait like a loop would, or dont and the code goes on
// the function gets all changes of one tick together, like sdb.watch, so many changes can be handled at once

function on_change (changes) { for (const { key, value } of changes) console.log(key, value) }
function on_other (changes) {}
```

under it its plain messages in our format, nothing hidden in a wrapper (serapath, "closes to the metal", so developers see how it works and can add sugar themselves)

```js
// page -> vault, subscribe
{ head: [page, vault, 7], refs: {}, type: 'subscribe', data: ['settings/'], meta: { time } }
// vault -> page, one per tick with all changes of that tick, they point back to the subscribe
{ head: [vault, page, 3], refs: { cause: [page, vault, 7] }, type: 'change', data: [{ key: 'settings/theme', value: 'dark' }], meta: { time } }
// page -> vault, stop
{ head: [page, vault, 8], refs: { cause: [page, vault, 7] }, type: 'unsubscribe', data: null, meta: { time } }
```

- `subscribe` is only for one peer or device u ask directly. a public feed is just replicated, no subscribe needed
- `head` is `[by, to, mid]`, and `by` / `to` are always ids. between devices the device keys, the message is a block in the senders hypercore and the receiver answers in its own, `mid` is the `core.length`. inside one app the ids can be a `Symbol(...)` of the module path, with the device key (and the identity when it goes to another person) in front when it leaves the device
- by default these are plain messages over a port (the local shortcut). a channel only gets real hypercores when its needed, like a remote debugging session someone else can watch, so the api and the messages have to be the same both ways and the upgrade happens behind it
- callbacks like `on_seed_phrase` become messages the other side answers, like `seed.confirm` / `seed.confirmed`
- no `cli vault put ...` for now, only once we need it (serapath)
