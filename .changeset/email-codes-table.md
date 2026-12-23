---
"@openprim/auth": minor
---

Codes by email come with their table. Pass `store: dbOtpStore(db)` from `@openprim/auth/otp-email/db` to `createOtpEmail`, and create the table `auth_otp_codes` with `pushSchema(db)`. It runs on Postgres and on D1. A code that nobody used is deleted a day after it ended. A store of your own works as before.
