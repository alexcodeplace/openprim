---
"@openprim/tenancy": minor
---

An invited member can be let in now, and a frozen one back in:

```ts
await teams.approveMember(teamId, userId)
await teams.unfreezeMember(teamId, userId)
```

- `approveMember` never brings back somebody who is frozen: it throws `MembershipFrozenError`.
- `unfreezeMember` gives back the status from before. Whoever was only invited still has to be approved.
- Both work with `dbTenants` and `createMemoryTenancyStore`. If you wrote a `TenancyStore` of your own, add `activateMember` to it, and let `freezeMember` save the status from before. Without `activateMember`, both calls throw, and everything else works as before.
- `createMemoryTenancyStore` keeps the last active owner now, as `dbTenants` does: removing or freezing them, or giving them another role, throws `LastOwnerError`.
- These calls don't check who makes them. The README shows a check for all of them.
