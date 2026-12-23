---
"@openprim/tenancy": minor
---

`teams.can(teamId, userId, 'projects:read')` answers whether somebody may do one thing in a team. The team comes first, as in the calls that change members. `resolveCapabilities` still gives you the whole list.
