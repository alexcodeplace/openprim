---
"@openprim/util": minor
---

One way for a page to ask your own server:

- `handleCalls(request, { origin, actor }, calls)` from `@openprim/util/calls` answers several calls at one address. It checks who is signed in, every value that comes from the browser (`date` takes years with four digits), and that a change comes from your own site.
- `httpCalls(url)` from `@openprim/util/calls/browser` asks it. Every failure is an `HttpError` with `code`, `status`, `message` and `fields`, and dates arrive as dates.
- `askJson(url, init)` does the same for one request to a route of any shape.
