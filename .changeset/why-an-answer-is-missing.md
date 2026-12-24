---
"@openprim/util": minor
"@openprim/marketing": patch
"@openprim/ai": patch
---

`readBoundedBytes` and `readBoundedText` from `@openprim/util/outbound-fetch` say with a code of `OutboundFetchError` why there is no answer. `retryable` says whether another try is worth it.

| Before | After |
|---|---|
| `error instanceof TypeError` for a body that is no UTF-8, from `readBoundedText(response)` | `isOutboundFetchError(error) && error.code === 'invalid_text'`, with `retryable: false` |
| the stream's own error when the connection breaks off, from `readBoundedBytes(response)` and `readBoundedText(response)` | `isOutboundFetchError(error) && error.code === 'network'`, with `retryable: true` and the stream's own error in `error.cause` |

If you have a `switch` or a `Record` over `OutboundFetchErrorCode`, add `invalid_text`.

The `signal` that you give to `outboundFetch` also ends the reading of the answer with the code `canceled`, so `readBoundedBytes` and `readBoundedText` don't need it again.

In `@openprim/marketing/brevo`, a key that no request can carry is a `MarketingProviderError` with `retryable: false`, before anything is sent.

In `@openprim/ai/google`, an answer that breaks off is a `TransientError` with the reason `network`, as with the other providers. So `executeWithFallback` asks the next one.
