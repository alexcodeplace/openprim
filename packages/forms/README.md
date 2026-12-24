# @openprim/forms

Define a form once, check what comes in, and keep the messages in your own database. A hidden field and a time check catch spam, and a double click saves one message.

More on the package page: [openprim.net/packages/forms](https://openprim.net/packages/forms)

```sh
npm install @openprim/forms @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { defineForm } from '@openprim/forms'
import { backWithErrors, formToken, receiveForm } from '@openprim/forms/receive'
import { dbSubmissions, formsSchema, pushSchema } from '@openprim/forms/store'
import { pglite } from '@openprim/db/pglite'

const db = pglite(formsSchema)
await pushSchema(db) // creates the table, once
const secret = 'replace-with-a-long-random-secret'

const form = defineForm({
  id: 'contact',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'message', type: 'textarea', label: 'Message', max: 2000 },
  ],
  antispam: { honeypot: 'website', minFillMs: 2000 },
})

// When you render the form: write these as hidden fields.
const hidden = await formToken(form, secret) // { _renderToken: '…', _key: '…' }

// When the form comes back, as a normal post or as JSON:
export async function POST(request: Request) {
  const result = await receiveForm(request, { form, store: dbSubmissions(db), secret })
  if (!result.ok) return backWithErrors(request, result) // or answer with result.errors
  if (!result.repeated) console.log('new message', result.value.data)
  return Response.redirect(new URL('/thanks', request.url), 303)
}
```

`defineForm` throws when there is a mistake in the form. For a form that comes from your database, `parseForm` gives you `{ ok, value }` or `{ ok, error }` instead.

A double click saves one message, and the second answer has `repeated: true`. For a form without JavaScript, `backWithErrors` sends the visitor back, and `readBack(request)` gives the page what they typed and what was wrong. Send its `clearCookie` along, so that it shows once. If you have the values already, call `recordSubmission` from `/store`.

Only `/store` and `/receive` need a database: `npm install drizzle-orm`. The form definitions and `/antispam` work without it.

`pushSchema(db)` creates the table, on Postgres and on Cloudflare D1. With Drizzle Kit, export `formsSchema` from your schema file instead. For migration files, `formsTableSql()` and `formsD1Sql()` give the SQL. The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`.

Suspicious submissions, like one sent sooner than `minFillMs` after you rendered the form, are saved with `spam: true`. Lists leave them out unless you ask for them. To add a captcha, put a `ChallengeAdapter` in `antispam.challenge` on your server, and in `antispam.challengeField` the name of the input that the captcha adds to your form, such as `cf-turnstile-response`. Pass the visitor's address as `ip` if you want it saved, and run `forgetSenders(db, { olderThanDays: 30 })` from `/store` once a day to remove addresses and browsers of older messages.

[Contact form without spam, saved in your own database](https://openprim.net/guides/contact-form-without-spam-astro-nextjs) has the form, the route and the email to you.

## Reading what came in

```ts
import { deleteSubmission, listSubmissions } from '@openprim/forms/store'

const admin = { userId: 'eve', capabilities: ['forms.read', 'forms.delete'] } // `auth.require` gives you this
const { items, nextCursor } = await listSubmissions(db, admin, 'contact', { limit: 20, includeSpam: true })
await deleteSubmission(db, admin, 'contact', items[0].id)
```

`getSubmission` gives one of them. Without the right, each of them throws `PermissionDeniedError`. `deleteSubmission` takes `onChange`, which returns queries of yours that are saved together with it, for example for an audit log. For the page itself there is `SubmissionsTable` in [`@openprim/forms-react`](https://www.npmjs.com/package/@openprim/forms-react).

## The forms and the messages in React

One route is the whole server side of `FormRenderer` and `SubmissionsTable`, in Astro, Hono or a Worker:

```ts
import { handleForms } from '@openprim/forms/http'
import { limitVisitors } from '@openprim/util/rate-limit'

export const ALL = ({ request }: { request: Request }) =>
  handleForms(request, {
    db,
    origin: 'https://app.example.com',
    actor: (answer) => auth.getSession(request, answer), // null for a visitor
    forms: [form],
    secret, // the one you gave formToken
    thanks: '/thanks', // where a visitor without JavaScript goes
    visitorLimit: limitVisitors(env.VISITOR_LIMITER, (request) => request.headers.get('cf-connecting-ip')),
    onMessage: async (message) => { if (!message.spam) await sendEmail(message) },
  })
```

`httpForms('/api/forms')` from `@openprim/forms-react` speaks to it from the browser. Visitors can only send a form that is in `forms`. Reading needs the right `forms.read`, and deleting `forms.delete`. `onMessage` hears of every message that is saved. One that was sent twice from the same page is saved once, when the form has what `formToken` gave. `getIp` saves the visitor's address with it. Without `forms`, nobody can send anything there.

Without JavaScript the browser sends the form to the same address itself: a normal post with the id of the form as `_form`, which `FormRenderer` writes for you. The visitor then goes to `thanks`, or back to the form, where `readBack(request)` has what they typed and what was wrong.
