import { hmacSign, hmacVerify } from '@openprim/util/crypto'
import type { VisitMark } from './report.js'

const MAX_PATH = 300
const MAX_WORDS = 80

/** These stay encoded: they would turn the path into another one, and a control character is text that a database or a link can't keep. */
const STAYS_ENCODED = /[%/?#\\\p{Cc}\p{Cs}]/gu

/** The one way in which a page is stored: `/caf%C3%A9/` and `//café?a=1` are both `/café`. Null for what is no path. */
function plainPath(path: string): string | null {
  const [pathname = ''] = path.split(/[?#]/, 1)
  if (!pathname.startsWith('/')) return null
  try {
    return `/${pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part).replace(STAYS_ENCODED, encodeURIComponent)).join('/')}`
  } catch {
    // A percent sign without its number, or half of a character.
    return null
  }
}

/** The words to keep, or undefined for what may be about a person: an email address, a phone number or the number of a card. */
function searchWords(search: string): string | undefined {
  // The normal form makes an @ and digits from other keyboards plain ones.
  const words = search.normalize('NFKC').replace(/[\p{Cc}\s]+/gu, ' ').trim().toLowerCase()
  if (words.length > MAX_WORDS || /[@\p{Cs}]/u.test(words) || (words.match(/\p{Nd}/gu)?.length ?? 0) > 6) return undefined
  return words || undefined
}

const message = ({ page, missed }: Pick<VisitMark, 'page' | 'missed'>) => JSON.stringify(['@openprim/visits', page, missed ?? null])

export interface MarkPageOptions {
  /** What somebody searched for on this page, when it found nothing. */
  missedSearch?: string
}

/**
 * Signs a page, so that nobody can report pages and searches that never were. Null for a page that can't be counted, because its path is
 * longer than 300 characters or can't be read.
 *
 * Mark only pages that exist, and none with a secret or a person in its address. The mark holds text from the address and the search, so
 * escape it like any other text when you write it into the page.
 */
export async function markPage(secret: string, path: string, { missedSearch = '' }: MarkPageOptions = {}): Promise<VisitMark | null> {
  if (!secret) throw new TypeError('markPage needs a secret')
  const page = plainPath(path)
  if (page === null || page.length > MAX_PATH) return null
  const missed = searchWords(missedSearch)
  const marked = missed === undefined ? { page } : { page, missed }
  return { ...marked, key: await hmacSign(message(marked), secret) }
}

/** Whether `markPage` made this mark with this secret. */
export const isOurMark = (secret: string, mark: VisitMark): Promise<boolean> => hmacVerify(message(mark), secret, mark.key)
