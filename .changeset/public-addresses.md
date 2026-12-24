---
"@openprim/util": minor
---

Requests to an address that somebody typed in can no longer end in your own network:

```ts
import { publicUrl } from '@openprim/util/public-address'
import { publicFetch } from '@openprim/util/public-address/node'

const url = publicUrl(input) // null for http, an IP address, localhost, db.internal, a password or a port
if (!url) throw new Error('not a public address')
const response = await outboundFetch(url, {}, { fetch: publicFetch, timeoutMs: 10_000 })
```

`publicFetch` is a `fetch` for Node that looks at the address while it connects, so a public name that leads to a private address is refused with a `NotPublicError`. On Cloudflare Workers, use `publicUrl` and the global `fetch` with the compatibility flag `global_fetch_strictly_public`. `isPublicIp` and `isPublicHost` answer the same question for one address or host.
