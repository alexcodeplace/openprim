// One bare address. "Name <a@b.c>" or a list would reach the same mailbox under another key.
const BARE_ADDRESS = /^[^\s<>,;:"()[\]\\@]+@[^\s<>,;:"()[\]\\@]+$/

/** The address in small letters, or null when this is not exactly one. */
export function normalizeEmail(email: string): string | null {
  const normalized = email.trim().toLowerCase()
  return normalized.length <= 254 && BARE_ADDRESS.test(normalized) ? normalized : null
}
