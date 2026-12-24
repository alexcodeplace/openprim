---
"@openprim/fields": minor
"@openprim/fields-react": minor
---

Fields come with their route and a client for the browser:

- `handleFields(request, { db, origin, actor, mayEdit })` from `@openprim/fields/http` loads and saves the values and blocks of a record, its versions, and options pages. `mayEdit` says who may change a record, and an options page names its own rights. With `definitions`, people can also create and change groups, blocks and options pages.
- `httpFields('/api/admin/fields')` from `@openprim/fields-react` speaks to it. `getValues` and `getBlocks` give what is stored, its version, and the definitions that an editor needs.
