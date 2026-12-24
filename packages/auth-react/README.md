# @openprim/auth-react

React hooks for signing in, signing up and choosing a new password, with your own forms around them. `RequireRole` and `RequireCapability` decide what a page shows, and `@openprim/auth` has the route behind it.

More on the package page: [openprim.net/packages/auth-react](https://openprim.net/packages/auth-react)

```sh
npm install @openprim/auth-react react react-dom
```

```tsx
import { AuthProvider, httpAuth, RequireCapability, useCurrentUser, useSignIn } from '@openprim/auth-react'

const client = httpAuth('/api/auth') // where `handleAuth` of @openprim/auth/http answers

export function Account() {
  return (
    <AuthProvider client={client}>
      <SignIn />
      <RequireCapability capability="post:write" fallback={<p>You cannot write posts.</p>}>
        <a href="/posts/new">New post</a>
      </RequireCapability>
    </AuthProvider>
  )
}

function SignIn() {
  const { user } = useCurrentUser()
  const { signIn, pending, error } = useSignIn()
  if (user) return <p>You are signed in.</p>
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        void signIn({ email: String(form.get('email')), password: String(form.get('password')) })
      }}
    >
      <input name="email" type="email" aria-label="Email" required />
      <input name="password" type="password" aria-label="Password" required />
      <button disabled={pending}>Sign in</button>
      {error && <p role="alert">{error.message}</p>}
    </form>
  )
}
```

- **`error.message` is what your server says,** in its words. Only when no answer comes, the browser has a text of its own: `httpAuth(url, { noAnswer: '…' })`.
  An `AuthClientError` also has a `code`, and `fields` for the places next to your inputs.
- Every call also throws, so you can wait for it: `await signOut(); navigate('/')`. If you don't wait, there is nothing to catch.
- If your server already knows who is signed in, pass it along: `<AuthProvider client={client} initialUser={user}>`, with `null` for nobody. The page
  then shows the right thing at once and saves a request.
- `RequireRole` and `RequireCapability` decide what to show. What somebody may do is up to your routes, with `auth.require`.

## New accounts and forgotten passwords

Both ask for the email only, and your server sends a link. Behind it is your page where they choose the password:

```tsx
const { signUp } = useSignUp()
await signUp({ email })              // null: nobody is signed in yet

const { request, reset } = usePasswordReset()
await request(email)

const secret = new URLSearchParams(location.hash.slice(1)).get('secret') ?? ''
await reset(secret, password)        // on the page behind the link, for both. Then they sign in
```

Show the same after `signUp` and `request`, whatever happened: "We have sent you an email if this address is right." The server doesn't say who has an
account, and your page can't know it either.

## A server of your own

Any object with the calls of `AuthClient` works in place of `httpAuth`. Leave out `signUp`, `requestPasswordReset` and `resetPassword` if your site
doesn't have them. If your `signUp` signs people in at once, return the user, and the hooks know it.
