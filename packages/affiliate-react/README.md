# Affiliate and referral React workspace

React hooks for the page where your partners see their links and earnings and ask for a payout. `@openprim/affiliate` keeps the numbers on your server.

More on the package page: [openprim.net/packages/affiliate-react](https://openprim.net/packages/affiliate-react)

```sh
npm install @openprim/affiliate-react react react-dom
```

```tsx
import { ProgramProvider, usePrograms, type ProgramBrowserClient, type ProgramWorkspace } from '@openprim/affiliate-react'

function ProgramControls() {
  const state = usePrograms()
  return <section aria-busy={state.pending}>
    <button disabled={state.pending} onClick={() => state.reload()}>Read current status</button>
    {state.error && <p role="alert">{state.error.message}</p>}
  </section>
}

/** Each method of `client` calls a route of yours, which reads the person from the session. */
export function Partners({ client, session, workspace }: {
  client: ProgramBrowserClient; session: { userId: string; revision: string }; workspace: ProgramWorkspace
}) {
  return (
    <ProgramProvider client={client} userId={session.userId} scopeKey={session.revision} initialData={workspace}>
      <ProgramControls />
    </ProgramProvider>
  )
}
```

Headless, owner-scoped program participation over injected authenticated server methods.
No browser earnings, account funding, destination verification or payout approval logic.

The host's server authenticates the real actor, resolves allowed program versions and
original account purpose/currency, and invokes `/programs`, `/conversions` and
`/welcome` of `@openprim/commerce-marketplace`, ledger/accounts and reviewed payout APIs. The owner field in a response is a
browser privacy check, not authentication. Browser payout input selects only a configured
program/currency/amount and an original operation ID; the server selects its actual verified
destination, minimum and approval policy. This provider never submits a transfer or accepts
a client paid/approval flag.

Every method returns the server's complete `ProgramWorkspace` wire response. Its declared
program metadata and original native DTOs stay separate: cash and credit currencies are
never summed, frozen balances remain visible, unknown payout outcomes retain their native
state, and a customer's expiring welcome coupon is not equated with the referring user's
qualification. A referrer sees their own links/conversions, not another customer's gift code.

`reviveProgramWorkspace` copies and bounds the entire wire value, revives exact signed64
minor-unit amounts and Dates, and checks owner/program/account consistency. Native bigint,
canonical integer strings and safe integers are accepted; missing values, unsafe numeric
money, sparse arrays, exotic objects and oversized UTF-8 data are rejected. Unknown private
fields are not returned. The UI never estimates earnings or makes missing balances zero.

Actions are single-flight. A call that fails throws, and `error` says why. On uncertain mutation
failure, original data is retained with `needsReload`; the caller explicitly reads and retries the
same captured operation identity. A read does not authorize replacing that ambiguous intent with another
payout/link request. No effect starts automatically on mount, SSR, StrictMode or re-render.
Changing the authenticated scope clears old data immediately and discards late replies.
Replacing the transport requires read recovery before further mutations. Returned data is
copied so local rendering code cannot alter provider recovery state.

Bind real visible buttons to the returned `pending`/`needsReload` states and announce failures
with accessible labels and live errors. The provider contains no DOM, styling, storage,
provider tokens or framework router assumptions. `ProgramBindingError` and its structural
guard expose safe stable codes and a text for the person rather than raw transport diagnostics.

The independent compiled consumer uses actual PostgreSQL signup, coupon, affiliate purchase,
account and reviewed-payout operations, then validates/SSR-renders their original results.
That proof is not a deployed marketplace or live destination/provider acceptance. The host
application must still wire actual authentication, read/command routes, event recovery and
cross-role browser controls against its deployment.
