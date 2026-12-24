---
"@openprim/tenancy": minor
---

`teams.actor(teamId, userId)` gives `{ userId, tenantId, capabilities }`, which every package takes as the one who does something. It has no capabilities for strangers, frozen members and teams that are not active. Roles have one place: `roles`, as a map or an adapter. Your tables stay as they are.

| Before | After |
| --- | --- |
| `teams.resolveCapabilities(userId, teamId)` | `(await teams.actor(teamId, userId)).capabilities`. **The team comes first** |
| `createTenancy({ store, rbac: createTriadRbac(db) })` | `createTenancy({ store, roles: createTriadRbac(db) })` |
| `createTenancy({ store, rbac: createFlatRbac({ roleMap }) })` | `createTenancy({ store, roles: roleMap })` |
| `createFlatRbac()` without a map | write its map yourself: `owner` and `admin` had `manage_settings`, `manage_users`, `moderate_posts`, `read`; `moderator` had `moderate_posts`, `ban_users`, `read`, `create_post`; `member` had `read`, `create_post`, `create_thread`; `guest` had `read` |
| `createFlatRbac`, `DEFAULT_FLAT_ROLE_CAPABILITIES`, `FLAT_ROLE_NAMES`, `FlatRbacConfig`, `FlatRoleName` from `@openprim/tenancy/rbac-flat` | removed, with the import path |
