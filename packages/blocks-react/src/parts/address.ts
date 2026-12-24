import { isSafeAddress } from '../document/shown'

const WITH_SCHEME = /^[a-z][a-z\d+.-]*:/i
const SITE = /^[^\s/?#@]+\.[^\s/?#@.]{2,}(?:[/?#]\S*)?$/

/** A link as somebody types it: `example.com` and `me@example.com` get what is missing. `null` when it leads nowhere. */
export function readAddress(typed: string): string | null {
  const address = typed.trim()
  if (!address || /\s/.test(address) || !isSafeAddress(address)) return null
  if (WITH_SCHEME.test(address) || /^[/#?]/.test(address)) return address
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(address)) return `mailto:${address}`
  return SITE.test(address) ? `https://${address}` : null
}
