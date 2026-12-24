/** A category, a tag or another term. */
export interface TermRef {
  id: string
  /** What kind of term it is, such as `category`. */
  taxonomy: string
  slug: string
  name: string
  parentId: string | null
  /** How many terms are above it. */
  depth: number
}

/** As it is in the database. A pending term belongs to an import that is not published yet. */
export interface StoredTerm extends TermRef {
  pending: boolean
}

/** How many levels a term can be below the root. */
export const MAX_TERM_DEPTH = 6

/** Taxonomies, slugs, entity types and record ids are in an index, and PostgreSQL has no room there for a very long text. */
export const MAX_KEY_LENGTH = 200

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** PostgreSQL can't save a zero character, or one half of a character that has two. */
const NOT_SAVABLE = /[\0\p{Cs}]/u

/** The id as both databases write it, or null when it can't be one. */
export const readId = (value: unknown): string | null => (typeof value === 'string' && UUID_RE.test(value) ? value.toLowerCase() : null)

/** The text without spaces around it, or null when nothing is left, or when it can't be saved. */
export function readText(value: unknown, max = Infinity): string | null {
  const text = typeof value === 'string' ? value.trim() : ''
  return text === '' || text.length > max || NOT_SAVABLE.test(text) ? null : text
}

/** Only what `TermRef` has, whatever else a row brings. */
export const toTerm = ({ id, taxonomy, slug, name, parentId, depth }: TermRef): TermRef => ({ id, taxonomy, slug, name, parentId, depth: Number(depth) })

/** Finds how many terms are above one. In a circle it gives more than `MAX_TERM_DEPTH`. */
export function depthIn(terms: Iterable<TermRef>): (term: TermRef) => number {
  const parents = new Map(Array.from(terms, ({ id, parentId }) => [id, parentId] as const))
  return (term) => {
    let depth = 0
    for (let above = term.parentId; above !== null && depth <= MAX_TERM_DEPTH; depth++) above = parents.get(above) ?? null
    return depth
  }
}
