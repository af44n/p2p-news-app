# test/web.js

vault tests in a real browser, with the vault in its SharedWorker like in the app.

```
npm run relay
npm run test:web   # builds vault.bundle.js, serves this page on port 9970
```

then open `http://datashell.localhost:9970/test/`, the results show on the page and in the console.

- the page only runs the tests. every tab of a device is an iframe on that devices origin, it gives the page a port into its vault worker and the page drives that vault with `daemon.connect`. device a is `box1.datashell.localhost` with 2 tab iframes that share one vault worker, like 2 browser tabs, device b is `box2.datashell.localhost`. every subdomain is its own origin with its own storage, like another device, but its all one server. the page itself is on `datashell.localhost`, so the iframes are the same site and the browser doesnt treat their storage as third party
- closing a tab is removing its iframe, the worker sees it close like a closed browser tab
- at the end the real app page runs in one more iframe on its own origin (`ui-<run>.datashell.localhost/?debug`) and the page drives its ui with [debug-protocol](../lib/node_modules/debug-protocol/README.md), it makes an account, types 3 seed words back and writes a post
- every run uses its own vault (`identity-test-<run>`), a tab deletes the vaults of older runs first

it checks: a seed makes a vault and shows the seed phrase once, tab 2 gets the vault tab 1 made, a value tab 1 puts is read by tab 2 and its audit entry has the bee length (`meta.views`), the user key is in the vault and the seed phrase isnt saved, both tabs share one news app and see each others posts, a wrong verification code is refused, device b pairs and can write right away (it used to throw Not writable), posts (also a 40KB one) reach device b, a value device b puts reaches device a, and after device a's webrtc tab closes a post from its other tab still reaches device b, and through the app ui an alert for an empty name is caught, the 24 seed words are read and 3 typed back, and a post shows in my blog

## how a device iframe is made and driven

there are 2 ways in, both over postMessage. the vault of a device through a tab iframe (`daemon.connect`), and the ui of a whole app page through [debug-protocol](../lib/node_modules/debug-protocol/README.md)

a device is an origin. `box1.datashell.localhost:9970` and `box2.datashell.localhost:9970` are 2 devices, each with its own storage and its own vault worker, served by the same server. a tab of a device is an iframe on that origin, `/test/#tab:<run>:<label>` makes `test/web.js` run as a tab (`serve_tab`) instead of as the runner

```js
// in the runner page (open_tab in test/web.js)
const tab = await open_tab('http://box1.datashell.localhost:9970', run, 'device a, tab 1')
// 1. makes the iframe and waits for it to load
// 2. makes a MessageChannel and posts { type: 'tab' } with one end of it into the iframe
// 3. the iframe passes that port on to its SharedWorker (vault.bundle.js), holding a tab lock while it lives
// 4. the runner wraps the other end with daemon.connect, so it gets the same vault api a page gets from daemon.up()
await tab.authenticate({ username: 'ali', on_seed_phrase: words => { /* the 24 words */ } })
await tab.vault_put('test/hello', { from: 'tab 1' })
const news = (await tab.open_app('ali:p2p-news-app', 'ali')).news_app()
await news.create_post('hello from a', 'web test')
tab.close_tab() // removes the iframe, the worker sees the tab lock go away like a closed browser tab
```

callbacks like `on_seed_phrase` or `on_verification_code` work over the port too, so pairing 2 devices is `create_vault_invite` on one tab and `authenticate({ invite_code, on_verification_code })` on a tab of the other device, then `verify_vault_pairing(code)` on the first

the ui way is `debug_protocol.connect(frame)` on an iframe with the real app page (`?debug`), then `click`, `type`, `read`, `dialogs`, `answer` on the system or app document, see its readme

## how to write a scenario test

1. pick the devices, every device is a subdomain (`box3.datashell.localhost:9970` is a third device, nothing else to set up)
2. open the tabs with `open_tab(origin, run, label)`, 2 tabs on one origin are 2 browser tabs of one device sharing its vault worker
3. do the steps through the vault api of the tabs (`authenticate`, `vault_put`, `open_app`, pairing ...) or through the ui with the debug protocol
4. wait on updates, not on timers. `wait_for(source, fn)` checks `fn()` again on every update of a vault or news app and gives its first value that isnt empty
5. `check('what should be true', ok, info)` writes ok / NOT ok to the page and the console, the page shows `x/y ok` at the end
6. every run uses its own vault folder (`identity-test-<run>`), so runs dont see each other, old folders get deleted by the next run

a new scenario is a new block of steps + checks in `run_tests` (or its own function like `drive_ui`), the helpers are at the end of `test/web.js`
