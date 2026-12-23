---
"@openprim/auth": minor
---

Codes by email come with their table. Pass `store: dbOtpStore(db, { secret })` from `@openprim/auth/otp-email/db` to `createOtpEmail`, and create the table `auth_otp_codes` with `pushSchema(db)`. It runs on Postgres and on D1. A code that nobody used is deleted a day after it ended.

The table keeps an HMAC of each code, made with your `secret` of at least 32 characters. A store of your own works as before. Give it `hashOtp(key, code)` to do the same there.

With `errorResponse` from `@openprim/util/errors`, a wrong address is answered with `OTP_EMAIL_INVALID` (422), and your `rateLimit` with `RATE_LIMITED` (429).
