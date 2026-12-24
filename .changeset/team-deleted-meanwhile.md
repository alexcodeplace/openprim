---
"@openprim/tenancy": patch
---

`addMember` throws `TenantNotFoundError` for a team that is deleted at the same moment, too.
