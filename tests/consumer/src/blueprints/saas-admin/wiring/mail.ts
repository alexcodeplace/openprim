/** Every email of the app. `adapter` is `resend(key)` from `@openprim/mail/resend`, for example. */
import { createMail, type MailAdapter } from '@openprim/mail'

const FROM = 'Reports <hello@app.example>'

export function createEmails(adapter: MailAdapter, origin: string) {
  const mail = createMail(adapter)
  return {
    password: (to: string, secret: string) => mail.send({
      from: FROM, to, subject: 'Your password', text: `Choose your password here: ${origin}/password#token=${secret}`,
    }),
    invitation: (to: string, team: string, secret: string) => mail.send({
      // In one line, because somebody chose this name.
      from: FROM, to, subject: `Join ${team.replace(/\s+/g, ' ')}`, text: `Open this link to join: ${origin}/join#secret=${secret}`,
    }),
    /** `key` stays the same when the job runs again, so that Resend and Brevo send it once. */
    planStarted: (to: string, key: string) => mail.send({
      from: FROM, to, subject: 'Thank you for your payment', text: `Your team has the Pro plan now: ${origin}/plan`, idempotencyKey: key,
    }),
  }
}

export type Emails = ReturnType<typeof createEmails>
