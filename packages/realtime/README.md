# @openprim/realtime

A WebSocket client for the browser that reconnects by itself, with growing pauses. It reads typed events from a server that sends JSON, and has helpers for the other end on Cloudflare Workers.

More on the package page: [openprim.net/packages/realtime](https://openprim.net/packages/realtime)

```sh
npm install @openprim/realtime
```

```ts
import { createRealtime } from '@openprim/realtime/client'

const live = createRealtime('wss://example.com/live')
live.subscribeStatus((status) => console.log(status)) // connecting, open, reconnecting, …

const stop = live.on('order.paid', (event) => console.log(event)) // connects, and again when the connection breaks
stop() // closes the connection when nobody else listens
```

The server sends each event as JSON with a version and a type, such as `{ "v": 1, "type": "order.paid", "orderId": "7" }`. Anything else is
dropped. To check the other fields and to have them typed, pass `parse`: it gets the data and returns your event, or null. In React, take the
hooks of [`@openprim/realtime-react`](https://www.npmjs.com/package/@openprim/realtime-react).

## Entry points

- **`@openprim/realtime/client`** — `createRealtime`, for the browser.
- **`@openprim/realtime`** — type-only barrel (browser-safe, isomorphic). No runtime code; safe for client bundles.
- **`@openprim/realtime/server`** — `cloudflare:workers`-locked helpers (`publishEvent`, `acceptHibernatable`, `broadcastFrame`, `createQueueConsumer`, `verifyInternalSecret`, `computeOffline`). Requires a Workers runtime (`Queue`, `DurableObjectState`, hibernatable WebSockets). **Cannot run on Node.**

Import types from the barrel in browser code; import `/server` only from Worker / Durable Object code.
