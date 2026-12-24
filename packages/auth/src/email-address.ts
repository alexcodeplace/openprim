// One bare address. "Name <a@b.c>" or a list would reach the same mailbox under another key.
const BARE_ADDRESS = /^[^\s<>,;:"()[\]\\@]+@[^\s<>,;:"()[\]\\@]+$/

/**
 * The address in small letters and without spaces around it, or null when this is not exactly one: a name in front of it, a list or a space
 * inside make it something else. `createUser` checks nothing, so ask this first for an address that somebody typed.
 */
export function normalizeEmail(email: string): string | null {
  const normalized = email.trim().toLowerCase()
  return normalized.length <= 254 && BARE_ADDRESS.test(normalized) ? normalized : null
}
