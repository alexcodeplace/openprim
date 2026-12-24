# Outbound HTTP on Workers and Node

`@openprim/util/outbound-fetch` sends one outbound request from server code that runs on Cloudflare Workers (workerd) or Node, follows no redirect, and reads bodies within a bound. Packages that call a provider's HTTP API use it instead of calling fetch with their own redirect option.

## Why

Cloudflare Workers' fetch accepts only `redirect: 'follow'` or `'manual'`. `redirect: 'error'` throws `TypeError: Invalid redirect value, must be one of "follow" or "manual"` before any request is sent. A package that passes `'error'` works under Node and fails every request in a Worker; its own tests, which stub fetch, never see it. `'follow'` would send the request's credentials (API keys, bearer tokens) on to whatever the Location names.

## Request

`outboundFetch(input, init?, { fetch?, signal?, timeoutMs? })`:

- Sends exactly one request through `fetch` (injected) or `globalThis.fetch` (read at call time), with the caller's init and `redirect: 'manual'`. The init's own `redirect` and `signal` are ignored.
- `signal` is the caller's cancellation; it also cancels a body still being read. `timeoutMs` is a deadline for the request: any positive finite number, rounded up to a whole millisecond (so `1.5` is 2 ms on every runtime), at most `OUTBOUND_MAX_TIMEOUT_MS` (2^31 - 1 ms, about 24.8 days) after rounding, else `RangeError` before sending. A longer deadline is refused, not capped: Node clamps a timer delay above 2^31 - 1 ms to 1 ms, so it would fire at once, and a silent cap would change what the caller asked for. The call races the deadline and the caller's signal, so a transport that ignores its signal still rejects at the deadline with `deadline` (or at the abort with `canceled`); a response it hands over later has its body cancelled. It is a timer of its own, cleared when the response arrives, so it never cuts off a body sent after the status: a body read is bounded by the reader's own `timeoutMs`.
- A redirect answer is any 3xx status or an opaque redirect (`response.type === 'opaqueredirect'`, status 0, as a browser-like runtime gives). Its body is cancelled and the call rejects with `OutboundFetchError('redirect')`, `status` set. The Location is never requested.
- Any other answer, success or failure, resolves for the caller to judge.

## Errors

`OutboundFetchError` has `name: 'OutboundFetchError'`, `code`, `retryable`, `status` (redirects only) and, for transport failures, the transport's own error as the non-enumerable `cause`. `invalid_request` has no cause, because the runtime's error quotes the address or the header. Its message is fixed per code and carries no URL, header, body or cause text. `isOutboundFetchError` is a structural guard, so a copy bundled into another package is recognized.

| Condition | code | retryable |
| --- | --- | --- |
| A redirect answer | `redirect` | no |
| The transport rejected (connection, DNS), or the connection broke off while the body was read | `network` | yes |
| The transport rejected an address that is not absolute or has a user or password in it, or a header it refuses | `invalid_request` | no |
| `timeoutMs` passed before the answer | `deadline` | yes |
| The caller's signal aborted, before or during the request or the body read | `canceled` | no |
| A body over its bound | `too_large` | no |
| A body that is no UTF-8, in `readBoundedText` | `invalid_text` | no |

## Bounded reads

`readBoundedBytes(response, { maxBytes?, signal?, timeoutMs? })` reads the whole body. `maxBytes` defaults to `OUTBOUND_MAX_BYTES` (16 MiB); a non-negative safe integer, else `RangeError`. A declared `Content-Length` over the bound, or more streamed bytes than the bound, cancels the body and rejects with `too_large`; exactly the bound is accepted. An aborted signal cancels the body and rejects with `canceled`, and the signal that `outboundFetch` got for the response counts like the read's own. Any other error of the stream is `network`, with that error as the `cause`. `timeoutMs` (same rule as the request's, including the 2^31 - 1 ms maximum) bounds the whole read: past it the body is cancelled and the read rejects with `deadline`, even when the source ignores the cancel; the caller's signal likewise ends a read whose source ignores the cancel. `remainingMs` never answers more than the maximum. `remainingMs(startedAt, budgetMs)` gives what is left of a call's budget (at least 1 ms), so a call site can bound request and read together: the request with the budget, the read with what is left. A missing body reads as zero bytes. `readBoundedText` decodes the bytes as strict UTF-8 (anything else is `invalid_text`).

## Users

`@openprim/ai/google` (models.list, generateContent; redirect → `FatalError`, other transport failures → `TransientError`, 16 MiB through `readBoundedBytes`), `@openprim/mail/resend` (redirect → non-retryable `MailProviderError`), `@openprim/billing` PayPal (payout and subscription fetch wrappers, `requestJson`), `@openprim/invoicing` Morning reader. Each keeps its own options (deadline, `cache: 'no-store'`, `credentials: 'omit'`, idempotency headers) and its injected fetch. The 15 s budgets of Resend, Morning and the PayPal wrappers bound the request and then the body read with what is left (the PayPal wrappers read the body within it and hand the client a buffered response); the Google adapter's body read follows its own cancellation and deadline signal. `@openprim/ai`'s System One and Vercel evaluation transports already send `redirect: 'manual'` with their own typed redirect handling and are left as they are.

`scripts/no-redirect-error.test.mjs` (in `test:scripts`) fails on any `redirect: 'error'` passed or expected (`init.redirect, 'error'`, `.toBe('error')`, `!== 'error'`) in a package's `src`, `tools` or `tests`, or in the root `tools`, so a smoke test or fixture that still expects it fails at once. A line that names it on purpose (a test proving workerd refuses it) carries the marker `redirect-error-allowed`.
