---
"@openprim/auth-react": patch
"@openprim/forms-react": patch
---

An error of `useSignIn`, `useSignOut`, `useSignUp`, `usePasswordReset`, `useFormSubmit` and `useSubmissions` shows up once: in `error` when your screen uses it, and otherwise at the `Button` or `Form` that waits for the call, or in the browser's own report. Give `useSubmissions` a client that is made once, outside your components.
