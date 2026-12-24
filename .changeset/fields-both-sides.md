---
"@openprim/fields": minor
"@openprim/fields-react": minor
---

Fields come with their route and a client for the browser:

- `handleFields(request, { db, origin, actor, mayEdit })` from `@openprim/fields/http` loads and saves the values of a record. `mayEdit` says who may change it. With `definitions`, people can also create and change groups.
- `httpFields('/api/admin/fields')` from `@openprim/fields-react` speaks to it. `getValues` gives the values, their version and the groups that the record has fields from.
