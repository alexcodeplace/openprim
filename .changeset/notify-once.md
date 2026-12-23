---
"@openprim/notifications": minor
"@openprim/tenancy": minor
"@openprim/util": minor
---

`@openprim/notifications`: `notify` can send two equal events that arrive at the same moment once.

- **Add `claim` and `release` to your `DedupStore` for that.** `claim` reserves an event before it is sent, and `release` gives it back when the send fails. The README has a store for Postgres that you can copy. A store with `seen` and `mark` alone works as before, and two equal events at the same moment can then both go out.
- With `claim`, the second call gets `status: 'failed'` with `code: 'in_progress'` and `retryable: true` while the first one is sending. Another try gets `deduped`, or sends the event if the first call failed.
- An event that went out is reported as `sent`, also when `mark` fails afterwards. It was reported as failed, so a job sent it again. You find a warning in the log instead, without the recipient.

`@openprim/tenancy`: whoever creates a team with `createMemoryTenancyStore` is its first member, with the role `owner`, and gets what that role allows. If you add the owner yourself, that still works and sets the role. If your roles have another name for it, pass `{ ownerRole: 'OWNER' }`. A test that counts the members of a new team finds one more. If you wrote a `TenancyStore` of your own, let `createTenant` save the owner as an active member, too.

`@openprim/util`: `outboundFetch` has a new error code, `invalid_request`, for an address or a header that can not be sent. It is not retryable and has no `cause`. If you list all codes, add it. `readBoundedBytes` always rejects with `canceled` when its signal is aborted.
