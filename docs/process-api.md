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

1. one api shape for both, groups of named actions. serapath decided the groups on 7 Dec. `pkg` and `bot` from basim (`cap` becomes part of `bot`), `app` (not `apps`), `pod` (a person owned device) for pairing and for listing the paired devices and their status, and a generic `on` for subscribing (`pkg.on`, `bot.on` work the same way). what we called `vault` (`put`, `get`, `del`, `watch`) becomes `disk`, so `vault = { disk, pkg, bot, app, pod, on }`. live objects only where an action needs them (`watch` streams like his `line`)
2. one message format, our `{ head, refs, type, data, meta }`, `type` = `kind.action`, `data` = args, the answer points back with `refs.cause`. his socket.js stays (one json per line), only the fields change. serapath said yes (7 Dec)
3. on the cli the vault runs inside his daemon as one more group, in the browser the vault worker serves the same groups, so an app gets the same api from `daemon` on both. serapath, sounds good. the daemon file that runs stays `daemon.js`, the file that spawns it or connects to it is `datashell.js`
4. callbacks become actions the other side answers (e.g. the daemon asks `seed.confirm` and the command answers), so the format stays plain json. subscribing and unsubscribing become `type: 'on-xyz'` and `type: 'off-xyz'` (serapath, 7 Dec)

## what the vault is used for today, and the group it belongs to

serapath asked what every `put` / `get` / `del` / `watch` of the vault is for, each use maps to one group. the vault bee keeps its keys in `vault-records.js`, this is from there and from who calls them

- `apps/`, `device_apps/` are the app records, `app`
- `paired_devices/`, `devices/noise/`, `writer_requests/`, `pending_invites/active` are devices and pairing, `pod`. the system ui (`websys-ui.js`, `clisys-ui.js`) writes `paired_devices/` itself today
- `user/public_key` is the person, `pod`
- `packs/` are the named disks, `pkg` (`packs.js` writes them)
- what an app stores through `vault_put` / `vault_get` / `vault_del` / `vault_watch` (`lib/datashell.js`, under `<app_instance_id>/`, the news app watches `subscribed_peers` like that) is its own data, `disk`
- `config/relays` and `config/default_relay`, the relay urls the user added, dont fit one group clearly, they are settings of the person or the device. open, `pod` is my guess
- nothing is a `bot` yet, bots run from packs and have no records in the vault bee

questions for basim: is the `kind.action` type ok with u, and should the vault group live in runtime.js or in a module the daemon loads?

## the grouped api, how it could look (proposal, 21 and 22 nov)

**proposal**, nothing built. this is what i showed in the worklog-56 thread, changed with what serapath said there (21 nov, 10:31 to 10:54 PM). grouped means the actions are grouped by what they work on (`disk.put`, `pod.invite`) instead of the flat `vault_put`, `create_vault_invite` we have now, it has nothing to do with corestore namespaces. the plan is to build it one group at a time, `disk` first, then `pod`, then `app`

```js
const datashell = require('datashell')
const vault = await datashell()

const {
  disk, pkg, bot, app, pod, on
} = vault

await disk.put('settings/theme', 'dark')  // now vault_put
const theme = await disk.get('settings/theme') // now vault_get
await disk.del('settings/theme')           // now vault_del

const invite = await pod.invite()       // now create_vault_invite, then verify_vault_pairing / deny_vault_pairing
const devices = await pod.list()        // now get_paired_devices, remove one with remove_device
const apps = await app.list()           // now list_apps, get_app, open_app
```

the groups and the names are the ones serapath wrote in his example on 7 Dec, and he said this file makes sense to him

watching is a function, not a loop. serapath wasnt a fan of `for await` for it, the code after the loop never runs and the loop body cant be changed later

```js
disk.watch('settings/', on_change)  // subscribe
disk.watch('settings/', on_other)   // the same path with another function switches the listener
disk.watch('settings/')             // no function stops it
// it returns a promise, await it to wait like a loop would, or dont and the code goes on
// the function gets all changes of one tick together, like sdb.watch, so many changes can be handled at once

function on_change (changes) { for (const { key, value } of changes) console.log(key, value) }
function on_other (changes) {}
```

under it its plain messages in our format, nothing hidden in a wrapper (serapath, "closes to the metal", so developers see how it works and can add sugar themselves)

```js
// page -> vault, subscribe
{ head: [page, vault, 7], refs: {}, type: 'on-watch', data: ['settings/'], meta: { time } }
// vault -> page, one per tick with all changes of that tick, they point back to the subscribe
{ head: [vault, page, 3], refs: { cause: [page, vault, 7] }, type: 'change', data: [{ key: 'settings/theme', value: 'dark' }], meta: { time } }
// page -> vault, stop
{ head: [page, vault, 8], refs: { cause: [page, vault, 7] }, type: 'off-watch', data: null, meta: { time } }
```

- `on-watch` is only for one peer or device u ask directly. a public feed is just replicated, no subscribe needed
- `head` is `[by, to, mid]`, and `by` / `to` are always ids. between devices the device keys, the message is a block in the senders hypercore and the receiver answers in its own, `mid` is the `core.length`. inside one app the ids can be a `Symbol(...)` of the module path, with the device key (and the identity when it goes to another person) in front when it leaves the device
- by default these are plain messages over a port (the local shortcut). a channel only gets real hypercores when its needed, like a remote debugging session someone else can watch, so the api and the messages have to be the same both ways and the upgrade happens behind it
- callbacks like `on_seed_phrase` become messages the other side answers, like `seed.confirm` / `seed.confirmed`
- no `cli vault put ...` for now, only once we need it (serapath)
