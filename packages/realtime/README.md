# @openprim/realtime

A WebSocket client for the browser that reconnects by itself, with growing pauses. It reads typed events from a server that sends JSON, and has helpers for the other end on Cloudflare Workers.

More on the package page: [openprim.net/packages/realtime](https://openprim.net/packages/realtime)

## Entry points

Isomorphic wire contract (`RealtimeEvent`, `ServerFrame`) plus Workers-locked server helpers.

- **`@openprim/realtime`** — type-only barrel (browser-safe, isomorphic). No runtime code; safe for client bundles.
- **`@openprim/realtime/server`** — `cloudflare:workers`-locked helpers (`publishEvent`, `acceptHibernatable`, `broadcastFrame`, `createQueueConsumer`, `verifyInternalSecret`, `computeOffline`). Requires a Workers runtime (`Queue`, `DurableObjectState`, hibernatable WebSockets). **Cannot run on Node.**

Import types from the barrel in browser code; import `/server` only from Worker / Durable Object code.
