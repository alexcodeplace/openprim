# @openprim/realtime-react

React hooks for live events over a WebSocket that reconnects by itself. All hooks under one provider share a connection.

More on the package page: [openprim.net/packages/realtime-react](https://openprim.net/packages/realtime-react)

```sh
npm install @openprim/realtime-react @openprim/realtime react
```

```tsx
import { createRealtimeClient } from '@openprim/realtime/client'
import { RealtimeProvider, useChannel, usePresence } from '@openprim/realtime-react'

const client = createRealtimeClient({ url: 'wss://example.com/live' })

export function Room() {
  return (
    <RealtimeProvider client={client}>
      <Status />
    </RealtimeProvider>
  )
}

function Status() {
  const { status, lastFrame } = useChannel()
  const { online } = usePresence()
  return <p>{status}, {online.length} online, last event: {lastFrame?.type ?? 'none'}</p>
}
```

React to one kind of event with `useEvent`:

```tsx
interface OrderPaid { v: number; type: 'order.paid'; orderId: string }

useEvent<OrderPaid>('order.paid', ({ orderId }) => showMessage(`Order ${orderId} is paid`))
```

It doesn't render your component again. The type says what your server sends, and nothing checks it in the browser.

All the hooks under one provider share a connection. It opens with the first hook and closes after the last one. To show who's online, send the list from your server in a `presence` event. The server helpers in [`@openprim/realtime`](https://www.npmjs.com/package/@openprim/realtime) run on Cloudflare Workers.
