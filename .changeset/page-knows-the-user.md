---
"@openprim/auth-react": minor
---

`<AuthProvider client={client} initialUser={user}>` starts with the user that your server already found, or with `null` for nobody. The page then doesn't ask again. Without `initialUser` everything stays as it was.
