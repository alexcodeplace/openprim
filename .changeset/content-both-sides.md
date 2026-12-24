---
"@openprim/content": minor
"@openprim/content-react": minor
---

The content screens come with their route and their client:

- `handleContent(request, { db, origin, actor, sanitize })` from `@openprim/content/http` lists, saves, publishes, schedules and deletes entries, with the same rights as the functions of these names. A change from another website is refused, and so is an answer in the browser that is not from this route.
- `httpContent('/api/admin/content')` from `@openprim/content-react` is the `client` for the list, the hooks and the form. Dates arrive as dates. A client of your own works as before.
