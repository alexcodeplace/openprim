/**
 * community blueprint · wiring seam for `@openprim/mail`.
 *
 * wrap a capture adapter in createMail. In THIS blueprint mail is
 * consumed indirectly — it backs the 'email' channel of `@openprim/notifications` (see
 * wiring/notifications.ts), proving notifications composes ABOVE mail rather than beside it. The
 * capture array lets the composition test assert an email was actually emitted past both gates.
 */
import { createMail, type MailAdapter, type MailMessage } from '@openprim/mail'

export type CaptureMail = {
  mail: ReturnType<typeof createMail>
  sent: MailMessage[]
}

export function createCaptureMail(): CaptureMail {
  const sent: MailMessage[] = []
  const adapter: MailAdapter = {
    async send(msg) {
      sent.push(msg)
      return { id: `cap-${sent.length}`, provider: 'capture' }
    },
  }
  return { mail: createMail(adapter), sent }
}
