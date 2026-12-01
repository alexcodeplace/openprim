---
'@openprim/jobs': minor
---

Add `@openprim/jobs/retry` for transactional job insertion, fenced attempts, and event-driven
wakes. A handler can persist an explicit retry deadline or use the existing attempt-based backoff.
The next wake is the earliest pending deadline or lease expiry.
