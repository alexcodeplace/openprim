# @openprim/mail

One `mail.send()` for Resend, Postmark, Amazon SES, Brevo and SendGrid, so you can change providers and keep the code that sends. With Resend, Brevo and SendGrid it needs no other package, and attachments, batches and scheduled emails have imports of their own.

More on the package page: [openprim.net/packages/mail](https://openprim.net/packages/mail)

```sh
npm install @openprim/mail
```

```ts
import { createMail } from '@openprim/mail'
import { makeResendAdapter } from '@openprim/mail/resend'

export const mail = createMail(makeResendAdapter({ apiKey: process.env.RESEND_API_KEY! }))

await mail.send({
  from: 'Example Shop <hello@example.com>',
  to: 'ada@example.com',
  subject: 'Your order is on its way',
  text: 'It should be with you on Tuesday.',
  html: '<p>It should be with you on Tuesday.</p>',
})
```

## Pick a provider

Moving to another one means changing the adapter. Your `mail.send()` calls stay as they are.

| Provider | Adapter | Install |
|---|---|---|
| Resend | `makeResendAdapter({ apiKey })` from `@openprim/mail/resend` | |
| Amazon SES | `makeSesAdapter({ region })` from `@openprim/mail/ses` | `@aws-sdk/client-sesv2` |
| Postmark | `makePostmarkAdapter({ serverToken })` from `@openprim/mail/postmark` | `postmark` |
| Brevo | `makeBrevoAdapter({ apiKey })` from `@openprim/mail/brevo` | |
| SendGrid | `makeSendGridAdapter({ apiKey })` from `@openprim/mail/sendgrid` | |

Postmark keeps newsletters apart from other email. For those, make a second adapter with the ID of your broadcast stream: `makePostmarkAdapter({ serverToken, messageStream: 'broadcast' })`. `makePostmarkBatch` takes it too. Postmark [puts its own unsubscribe link](https://postmarkapp.com/support/article/1299-how-to-include-a-list-unsubscribe-header) in the emails of such a stream.

## Names

Put a name in front of the address, as in `Ada Lovelace <ada@example.com>`, and write it the way people should read it. Postmark and Amazon SES want quotes around a name with punctuation, and Amazon SES wants letters outside ASCII encoded. The adapters do both.

A `<` in a name is refused. So is an `@` together with a comma, a semicolon, a backslash, or a quote or parenthesis that is never closed.

## Headers and tags

```ts
await mail.send({
  from: 'Example Shop <news@example.com>',
  to: 'ada@example.com',
  subject: 'New in the shop',
  text: 'Three new lamps.',
  headers: {
    'List-Unsubscribe': '<https://example.com/unsubscribe/ada>',
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  },
  tags: { campaign: 'spring' },
})
```

Everything you set reaches your provider, or `mail.send()` throws and says which field it was. The one exception is `idempotencyKey`, which [only Resend and Brevo have](#when-a-send-fails). Tags are for finding emails later, and each provider files them its own way:

| Provider | Tags are | At most |
|---|---|---|
| Resend | tags | |
| Amazon SES | message tags | |
| Postmark | metadata | 10, with 20 characters in a name and 80 in a value |
| Brevo | tags such as `campaign:spring` | |
| SendGrid | categories such as `campaign:spring` | 10 |

Amazon SES takes 15 headers per email, in plain ASCII. It sets `Subject`, `Reply-To` and the like itself, so use the fields of the message for those. Brevo [takes your own headers and no standard ones](https://developers.brevo.com/reference/send-transac-email), without a list of which those are. Send yourself an email through it to see whether `List-Unsubscribe` arrives. A name in front of an address has 70 characters there at most.

## Attach files

Import your provider's attachments and hand them to the adapter:

```ts
import { readFile } from 'node:fs/promises'
import { createMail } from '@openprim/mail'
import { resendAttachments } from '@openprim/mail/attachments'
import { makeResendAdapter } from '@openprim/mail/resend'

const mail = createMail(makeResendAdapter({
  apiKey: process.env.RESEND_API_KEY!,
  attachments: resendAttachments,
}))

await mail.send({
  from: 'Example Shop <hello@example.com>',
  to: 'ada@example.com',
  subject: 'Your invoice',
  html: '<img src="cid:logo" alt="Example Shop"><p>Your invoice is attached.</p>',
  attachments: [
    { filename: 'invoice.pdf', contentType: 'application/pdf', content: await readFile('invoice.pdf') },
    { filename: 'logo.png', contentType: 'image/png', content: await readFile('logo.png'), contentId: 'logo' },
  ],
})
```

`content` is a `Uint8Array`, and a Node `Buffer` is one too. Give a picture a `contentId` to show it inside the HTML. Any image type works except SVG.

| Provider | Import | Largest email | Pictures in the HTML |
|---|---|---|---|
| Resend | `resendAttachments` | 40 MB | Yes |
| Amazon SES | `sesAttachments` | 40 MB | Yes |
| Postmark | `postmarkAttachments` | 10 MB | Yes |
| Brevo | `brevoAttachments` | | No |
| SendGrid | `sendgridAttachments` | 30 MB | Yes |

Files grow by a third on their way out, so 30 MB of PDFs fill a 40 MB email. Brevo doesn't say how large an email can be, so set a limit of your own there. Sending takes about six times the size of the files in memory, and a Cloudflare Worker has 128 MB.

File names can come straight from your users: one with a line break, a path or a double quote in it is refused. Which extensions and types you allow is up to you. The type is what the uploader says it is, and nothing here compares it with the bytes. For photos, `detectMimeFromMagicBytes` from `@openprim/uploads/magic-bytes` does.

## Send it later

```ts
import { makeResendScheduler } from '@openprim/mail/schedule'

const later = makeResendScheduler({ apiKey: process.env.RESEND_API_KEY! })

const { cancelId } = await later.schedule({
  from: 'Example Clinic <hello@example.com>',
  to: 'ada@example.com',
  subject: 'See you tomorrow at nine',
  text: 'Reply to this email if you can\'t make it.',
}, new Date('2027-01-14T09:00:00Z'))

await later.cancel(cancelId) // Ada moved her appointment
```

| Provider | Function | How far ahead | `idempotencyKey` |
|---|---|---|---|
| Resend | `makeResendScheduler` | 30 days | Yes |
| Brevo | `makeBrevoScheduler` | 72 hours | Yes |
| SendGrid | `makeSendGridScheduler` | 72 hours | No |

SendGrid stops cancelling 10 minutes before the email goes out, and [takes no more than 10 cancelled emails at one time](https://www.twilio.com/docs/sendgrid/for-developers/sending-email/stopping-a-scheduled-send). `cancel` throws when it refuses. To schedule a cancelled email again, use a new `idempotencyKey`: with the old one Resend and Brevo send nothing. To send files later, pass the same `attachments` as above.

## Send many at once

```ts
import { makeResendBatch } from '@openprim/mail/batch/resend'

const batch = makeResendBatch({ apiKey: process.env.RESEND_API_KEY! })

const results = await batch.send(
  subscribers.map(({ email, name }) => ({
    from: 'Example Shop <news@example.com>',
    to: email,
    subject: `${name}, your weekly digest`,
    text: digestFor(name),
  })),
  { idempotencyKey: 'digest-2027-week-2' },
)

results.forEach((result, i) => {
  if (!result.ok) console.log(`Email ${i} didn't go out:`, result.error.message)
})
```

The results are in the order of your list. Make it as long as you like: Resend takes 100 emails per request and the rest goes in the next one. If something fails halfway, send the same list with the same key again, and Resend skips the emails it already has. When Resend says you're too fast, the batch stops there: the emails that are left have an error with `retryable` and `retryAfterMs`.

`makePostmarkBatch({ serverToken })` from `@openprim/mail/batch/postmark` does the same, 500 per request and without a key. Send only the emails again whose error is `retryable`.

## When a send fails

```ts
import { MailProviderError, MailValidationError } from '@openprim/mail'

try {
  await mail.send(message)
} catch (error) {
  if (error instanceof MailValidationError) console.log('Fix this field:', error.field) // nothing was sent
  if (error instanceof MailProviderError && error.retryable) await sendAgainLater(message, error.retryAfterMs)
}
```

Log `error.message` and not the whole error. The message has no addresses and none of the provider's words. The words are in `error.cause`, except at Resend, and they can quote an address. `error.status` has the status of the provider's answer, such as 422.

When you send faster than your provider allows, the error is `retryable`. Resend, Brevo and SendGrid say how long to wait, and you get that in `error.retryAfterMs`. Postmark and Amazon SES don't. Amazon [suggests up to 10 minutes](https://docs.aws.amazon.com/ses/latest/dg/manage-sending-quotas-errors.html).

Set `idempotencyKey` on the message, and use the same key when you try again:

- Resend remembers it for [24 hours](https://resend.com/docs/dashboard/emails/idempotency-keys) and won't send the email twice. The same key with another message gets an error with the status 409.
- Brevo [ignores a key it has seen](https://developers.brevo.com/docs/heterogenous-versions-batch-emails) for 30 minutes. In that time a second try sends nothing, and `mail.send()` returns `duplicate: true`. Brevo has seen the key then, which doesn't tell you if the first email went out. After 30 minutes, a second try can send the email twice.
- Amazon SES, Postmark and SendGrid have no such key. Send twice and the email arrives twice.

## Test your emails

```ts
import { createMail } from '@openprim/mail'
import { makeFakeMailAdapter } from '@openprim/mail/testing'

const adapter = makeFakeMailAdapter()
const mail = createMail(adapter)

await signUp(mail, 'ada@example.com')

const { items } = await adapter.store.list()
console.log(items[0]?.record.subject)
```

To keep the emails in your own database, pass a store to `makeCaptureAdapter` from `@openprim/mail/capture`. For emails with files, pass either one `attachments: captureAttachments`.
