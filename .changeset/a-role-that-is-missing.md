---
"@openprim/tenancy": patch
---

- A request without a role gets `UnknownRoleError` (422), the same as one with a role that you don't have. This is for `setRole`, `add` and `handOver` of `createMembers`, and for `invite`. It was an error without a status.
- A request without the ID of a member or an invitation gets `NotAMemberError` or `InvitationNotFoundError` (404), the same as one with a wrong ID.
- With `handOver`, the owner leaves only for `{ leave: true }`, and not for `{ leave: false }`.
