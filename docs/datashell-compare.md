# our datashell code next to basims

serapath asked to compare our `datashell.js`, packs, disk-link, disk-loader and code-to-disk with basims, the implementation and the api, before any pull request. basims side is his pull request [nna0921/datashell#10](https://github.com/nna0921/datashell/pull/10) at [4419206](https://github.com/basim-12/datashell/tree/4419206e85a53d5699c95a9aa171b1907f7d13d5). ours is this repo at [27ee1ac](https://github.com/af44n/p2p-news-app/tree/27ee1ac0b73fec175095197a4b3268a555256b4a/lib) and the browser daemon in [af44n/datashell](https://github.com/af44n/datashell/tree/bb287fbb386fc7916c176e647f16cbcadb4a6230/lib/node_modules/daemon)

the target is still what we agreed on 7 dec in [process-api.md](process-api.md), groups of plain actions `{ disk, pkg, bot, app, pod, on }`, our `{ head, refs, type, data, meta }` with `type` = `kind.action`, and the vault as one more group inside basims daemon. neither side is there yet

short version, basims api and names stay and ours goes under them

## datashell.js

- both files have the same name but do different jobs. basims connects to the daemon over a socket in `~/.ds` and starts the daemon when nothing answers, then gives `ds.pkg.add(name, spec)` and the rest. thats the naming serapath gave, `daemon.js` runs and `datashell.js` spawns or connects
- ours boots everything inside one process. it opens the vault, runs the sys ui and then the app with its own namespaced vault. on the cli there is no daemon at all, the vault runs inside the command and its corestore is `./storage-identity-<name>` in whatever folder it was started from
- so basims `datashell.js` stays. our boot moves to the daemon side, the daemon opens the vault next to pkg and bot like his `runtime.js` does, and the sys ui talks to it like any command

## the daemon api

- basims messages are still `{ id, kind, action, args }` and cap is still its own group
- our browser daemon already sends our message format, but what it serves is a proxy of the whole vault object, the page calls `vault.user...` and gets stand ins for objects that live in the worker
- so both change. his `socket.js` stays (one json per line) with our fields, and our vault worker serves the same groups over the MessagePort. then `pkg.add` is the same message on both, only the pipe differs

## packs vs pkg

- basims `pkg` is the api of the cli commands, `add / all / see / out / del`. `add` takes a folder, a generator file, a package name, a drive id or a datlink. names live in `pkgs.json`, one Hyperdrive per package
- our `packs` is `create / list / get / pin / remove`. names live in the vault so every paired device sees them, the disk is an autodisk so all devices can write, and `pin` gives the length the indexers signed. but nothing calls it yet, only its own test
- so his api and names stay, and under them `pkgs.json` becomes the vault and the Hyperdrive becomes an autodisk, like serapath said in the review of the pkg readme, "`drive` becomes `disk`"

## disk-link vs ref/datlink

same 4 forms in the same order, `dat://<length>.<fork>.<id>.<hash>`. basims also takes a name in place of the id, has a binary form and checks every part. ours can go, packs uses his

## disk-loader vs load

both run code straight from a drive with bare-module and refuse `import()`. basims gives a drive only the modules it was granted and refuses `require(name)` with a computed name. ours reads the whole drive into memory first, so a computed name works. his fits caps, ours can go

## code-to-disk

has no match in basims. it copies one file and only what it requires into a disk without running it, thats how our cli app gets into an autodisk. his copies whole folders. it could stay as a helper of `load`

## open

basims `add` always makes a new drive with a new id, ours copies the folder into the same disk again so older pinned links still read their version. should `pkg` keep one disk per name and update it, or is a new drive every time the idea
