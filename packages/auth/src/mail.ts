type AuthMessage = { from: string; to: string; subject: string; text: string }

/** What sends the emails: `createMail` or an adapter of `@openprim/mail`, or a `send` of your own. */
export type MailSender = { send(message: AuthMessage): Promise<unknown> }

/** The name that this error has in `@openprim/mail`, so an app recognizes it no matter who refused the message. */
class MailValidationError extends Error {
  override readonly name = 'MailValidationError'
  constructor(message: string, readonly field: string) {
    super(message)
  }
}

const ADDRESS =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/
/** Ends a header, and what follows would be a header of its own. */
const LINE_BREAK = /[\r\n]/

/** One address, alone or behind a name. A name with an @ must not be readable as a list, or the email could name another address. */
export function isAddress(raw: string): boolean {
  const [, name = '', address = raw] = raw.match(/^([^<]*)<([^<>]+)>\s*$/) ?? []
  return ADDRESS.test(address.trim()) && !LINE_BREAK.test(raw) &&
    !(name.includes('@') && (/[,;\\]/.test(name) || /["(]/.test(name.replace(/"[^"]*"|\([^()]*\)/g, ''))))
}

/** Refuses what `createMail` refuses: an adapter that was passed as it is checks nothing. `mail.test.ts` compares the two. */
export function checkMessage(message: AuthMessage): void {
  for (const field of ['from', 'subject', 'text'] as const) {
    if (!message[field]?.trim()) throw new MailValidationError(`${field} is required`, field)
  }
  if (LINE_BREAK.test(message.subject)) throw new MailValidationError('subject has a line break', 'subject')
  for (const field of ['from', 'to'] as const) {
    // Without the address: errors end up in logs and answers.
    if (!isAddress(message[field])) throw new MailValidationError(`invalid address in ${field}`, field)
  }
}

export async function sendMail(mail: MailSender, message: AuthMessage): Promise<void> {
  checkMessage(message)
  await mail.send(message)
}
