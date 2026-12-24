---
"@openprim/auth": minor
"@openprim/auth-react": minor
---

Signing in needs one route on your server and one line in the browser. They are tested against each other.

```ts
// the server
import { handleAuth } from '@openprim/auth/http'
export const authRoute = (request: Request) => handleAuth(request, { auth, origin: 'https://app.example.com' })

// the browser
import { AuthProvider, httpAuth } from '@openprim/auth-react'
<AuthProvider client={httpAuth('/api/auth')}>…</AuthProvider>
```

`handleAuth` also takes new accounts and forgotten passwords, with a link by email that you send. Both get the same answer for every address, and so does a failed sign-in. The password for a new account is chosen behind the link.

## `@openprim/auth-react`

| Before | After |
| --- | --- |
| An `AuthClient` that you wrote | `httpAuth('/api/auth')`, or your own as before |
| `signUp`, `requestPasswordReset` and `resetPassword` had to be there, and threw when your site did not have them | leave them out |
| `AuthClient.signUp(input): Promise<Principal>` | `Promise<Principal \| null>`: null when they have to open a link first |
| `const user = await signUp({ email, password })` with `useSignUp` | `user` can be null |
| `SignUpInput` with `password: string` | `password?: string` |
| `signIn(…).catch(() => {})`, and the same for the other calls | `void signIn(…)`. A failure is in `error`, and the call still throws if you wait for it |

`httpAuth` takes only the answers of `handleAuth` for a success. When another page answers at this address, also with a 200, the call ends with an `AuthClientError`.

New are `AuthClientError` and `isAuthClientError`, with the `code` and the `fields` that the server gave.
