---
"@openprim/comments": minor
---

`getById` returns published comments. Pass the signed-in actor to also get that person's own comments, and a moderator to get any comment, as `list` already works. An edit by anyone but a moderator puts a published comment back to `pending`, so approve it again or run `moderate` on it.

**What you have to do:** if your moderation screen reads a comment with `getById`, pass the moderator as the third argument.
