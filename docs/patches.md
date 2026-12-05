
The patches are in `patches/` (one file per module and version) and `patch-package` applies them on `npm install` (the `postinstall` script).

# How we make and apply a patch

works the same in any repo, e.g. flamingo-node

1. once, add `patch-package` to `devDependencies` and `"postinstall": "patch-package"` to `scripts` in `package.json`
2. fix the file right in `node_modules/<module>/...` and try it
3. `npx patch-package <module>` writes the diff to `patches/<module>+<version>.patch` (a nested copy is `npx patch-package <parent>/<module>`, scoped ones work the same, `@scope/name`). to change a patch later, edit `node_modules` again and run the same command
4. commit only the `.patch` file, every `npm install` applies it again
5. when the module gets a new version the patch is for the old version number, check the `npm install` output. locally patch-package exits with 0 even when a patch didnt apply (on CI it fails), so a broken patch is easy to miss
6. send the fix upstream as a PR. once its merged and released, update the module and delete the `.patch` file

if the fix is in a module we have our own fork of, we dont patch, we point the dependency at the fork commit instead, like `"@hyperswarm/dht-relay": "github:serapath/hyperdht-relay#<commit>"` (and `overrides` if other modules depend on it too, like `sodium-universal`)

no patches are left now. the last one was blind-pairing (below), its one line in our own code now, [holepunchto/blind-pairing#15](https://github.com/holepunchto/blind-pairing/pull/15) still has the `closest` fix for upstream

# blind-pairing (was a patch, now a line in our code)

## Problem

The problem is that blind-pairing uses RTT value from the rawstream and uses it find the closest channel. THe rawstream object does provide the object in nodejs when using RAWUDP streams but this RTT value isn't available in the Browser Websocket. This is proven via logging this objetc and using checks to identity. The problem is that when this conditional check is ran:
```javascript

       // In browser rtt is undefined

        const { rtt } = ch._mux.stream.rawStream
        if (rtt < closest) channel = ch

```
, `undefined` would always return false. This means it will never choose any channel and would silently fail.

## Root Cause

With `custodial: false` the browser's noise stream runs over the relay's own `Stream` (dht-relay `lib/node.js` makes the `SecretStream` without a raw stream, `lib/stream.js` starts it on the relay stream), and that stream has no `rtt`.


## Solution

- our relay swarm gives every connection without an `rtt` an `rtt` of 0 (`give_rtt` in `lib/node_modules/identity-networking/identity-networking.js`), so blind-pairing can pick it and nothing in `node_modules` changes

## Code Change Summary

- `swarm.on('connection', give_rtt)` on the relay swarm, `give_rtt` sets `socket.rawStream.rtt = 0` when its missing
- `docs/blind-pairing-rtt-check.js` pairs 2 devices through a local relay like 2 browsers, without it pairing never starts, with it they pair

## Example Before

```js
        const { rtt } = ch._mux.stream.rawStream

        if (rtt < closest) channel = ch
```

## Example After

```js
function give_rtt (socket) {
  if (socket.rawStream && socket.rawStream.rtt === undefined) socket.rawStream.rtt = 0
}
```
blind-pairing itself still has `const closest = Infinity`, it never changes, so it takes the last peer in the list instead of the closest one. pairing still works, the fix for that is in the PR above



This lets `blind-pairing` finish in browsers too, node and bare connections have a real `rtt` anyway.


