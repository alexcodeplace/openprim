import { MailValidationError } from './index.js'

/** Headers or tags as pairs. One that is undefined is left out, as if it was not there, and null is refused. */
export function pairs(record: Record<string, string> | undefined, field: string): [string, string][] {
  return Object.entries(record ?? {}).filter(([, value]) => {
    if (value === null) throw new MailValidationError(`invalid ${field}`, field)
    return value !== undefined
  })
}
