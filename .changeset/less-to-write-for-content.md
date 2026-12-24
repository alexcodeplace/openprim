---
"@openprim/content": minor
---

Define a content type in one line. The labels, the names of the rights and the switches follow from it, and you can set each of them yourself:

```ts
const article = defineContentType({ key: 'article', name: 'Article', plural: 'Articles', public: true })
const statuses = defaultContentStatuses() // draft, scheduled, published, trashed
```

- `public` has no default, because it decides who can see something. Nobody has the rights, such as `article.create`, until you give them. Visitors need `article.read` to see published entries.
- `templates` and `outbox` are optional in everything you pass to the writes, for entries, definitions and imports. The functions for D1 still ask for `prepareEffects` or `prepareOutbox`.
- `slugFrom(title)` makes the last part of an address from a title. It keeps the letters of every script, and `put` takes only a-z, 0-9 and "-".
