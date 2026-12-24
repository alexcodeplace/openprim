---
"@openprim/visits": minor
---

New package: page views and visits without cookies, on Postgres or Cloudflare D1. `markPage` signs a page, `reportVisit` of `@openprim/visits/browser` reports it once somebody sees it, and `visitHandler` of `@openprim/visits/http` counts it. `readVisits` gives the days, pages, sources and searches that found nothing. It stores sums and nothing about a person.
