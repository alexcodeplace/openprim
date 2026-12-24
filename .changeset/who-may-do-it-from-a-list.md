---
"@openprim/util": minor
"@openprim/auth-react": patch
---

`can` and `assertCan` take `capabilities` as a list or as a set. Anything else, such as one text, gives no right. `RequireCapability` shows its children only for a list, too.

| Before | After |
| --- | --- |
| `Actor['capabilities']` is `readonly string[]` | `readonly string[] \| ReadonlySet<string>` |
| `actor.capabilities.includes('orders.manage')` on an `Actor` | `can(actor, 'orders.manage')` from `@openprim/util/actor` |

The user of `auth.require` and the actor of `createTenancy` still have a list.
