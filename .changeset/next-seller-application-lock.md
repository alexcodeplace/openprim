---
"@openprim/billing": minor
"@openprim/commerce-marketplace": minor
"@openprim/db": minor
"@openprim/util": minor
---

`@openprim/billing` and `@openprim/commerce-marketplace` use the new names in `@openprim/db` and `@openprim/util`. **Update `@openprim/db` and `@openprim/util` together with them.** Hashes that are saved, such as those of pickup proofs and of long webhook claims, stay valid.

While servers of the earlier version still run, `applySeller` doesn't wait for an application of the same user on one of them. Nobody becomes a seller twice, because the table allows one for each user: the second call fails, and can be repeated.
