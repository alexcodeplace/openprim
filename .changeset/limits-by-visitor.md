---
"@openprim/util": minor
"@openprim/auth": minor
"@openprim/uploads": minor
---

One way to limit how often a visitor may do something: `limitVisitors` from `@openprim/util/rate-limit`.

```ts
const visitorLimit = limitVisitors(env.VISITOR_LIMITER, (request) => request.headers.get('cf-connecting-ip'))

createCustomAuth({ …, rateLimit, visitorLimit })
```

It counts an IPv6 visitor by the network, the first 64 bits, because one home or server has all addresses in it. The visitor and the email now have numbers of their own: a whole office can share an address, and an email belongs to one person.

- `createCustomAuth` and `createBetterAuth` take `visitorLimit` beside `rateLimit`, which counts one email.
- `handleAuth` needs both when it sends emails.
- `uploads.receive(request, { …, visitorLimit })` asks it before the file is read.
- `visitorLimit.check(request, 'contact')` does the same in a route of your own. It throws `RateLimitedError`, a 429 in `errorResponse`.

| Before | After |
| --- | --- |
| `RateLimitedError` from `@openprim/auth` is an `AuthError`: `error instanceof AuthError` | It is the one of `@openprim/util/rate-limit`, with the same name and code, and still comes from `@openprim/auth`, too: `error instanceof RateLimitedError` |
