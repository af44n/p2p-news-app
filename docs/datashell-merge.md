# what moves into the datashell repo (proposal, to agree with basim)

u said its getting urgent that basims `scripts/` and our datashell parts go into the [datashell repo](https://github.com/playproject-io/datashell), so PRs go there. the layout u described is internal modules under `lib/node_modules/<name>`, each with its own README and DESIGN, and a root DESIGN.md as the overview. this lists what moves from where. nothing has moved yet

## whats in the datashell repo now

at `9d464fa`, `bin/cli.js`, `lib/node_modules/` with `STATE.js`, `io.js`, `localdb.js` and `net.js`, the examples in `web/` and the docs in `doc/`

## from basims `scripts/`

at flamingo-node `e52c15c`

- the cli and the daemon, `cli.js`, `commands.js`, `daemon.js`, `socket.js`, `remote.js`, `runtime.js`, `index.js`, `json.js`, `mirror.js`, `docs.js`
- `packs/`, `cap/`, `sandbox/`, `tasks/` and `reference/`, each already its own folder with a README
- his docs, `README.md`, `DESIGN.md`, `GLOSSARY.md`, `CODE.md`, `GENERATORS.md`, `STATUS.md`

## from p2p-news-app

- the vault, `identity`, `identity-operations`, `identity-networking`, `pairing-manager`, `vault-base`, `vault-records`, `automap`, `autodisk`, `auditcore`, `crypto-helpers`
- the process in the browser, `daemon`, `message`, `webrtc-bridge`, and `lib/vault-worker.js`, `lib/build-vault.js` and the page side in `lib/datashell.js`
- the system ui (logging in, pairing, the device list), `lib/websys-ui.js` and `lib/clisys-ui.js`, and the cli entry `lib/run.js`
- `lib/app-vault-test.js`, what an app gets from datashell
- links and loading code from disks, `disk-link`, `disk-loader`, `code-to-disk`
- testing with iframe devices, `debug-protocol`, `iframe-runtime`, `virtual-device` and `test/web.js`
- small ones, `dat-localhost`, `sleep-watch`, `local-storage-shim`, `relay`
- the specs, `autocore`, `ownbase`, `orgbase`

## stays in p2p-news-app

- the news app, `p2p-news-app`, `p2p-news-app-content`, `p2p-news-app-networking` and its ui, `lib/webapp-ui.js` and `lib/cliapp-ui.js`
- to decide, `datastructure-manager` (an app hands its structures to the vault with it) and `performance-monitor`

## where both have something

- packs, basims `scripts/packs/` and our `lib/node_modules/packs`
- the daemon, his `daemon.js` on the cli and our `daemon` in the browser. [process-api.md](process-api.md) proposes one api for both
- the cli, datashell already has `bin/cli.js` and basim has `cli.js`

## questions for basim

- do his folders move as they are, or as modules with a package.json each like ours
- for packs, the daemon and the cli, which one stays and what gets merged in
