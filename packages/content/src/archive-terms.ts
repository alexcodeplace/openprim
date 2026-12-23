import { eq } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { UUID_RE, type TermRef } from './model.js'
import { contentTerms, type ContentSchema } from './schema.js'
import { MAX_TERM_DEPTH } from './taxonomy.js'

export type ArchiveMode = 'merge' | 'replace'

export interface TermPlan {
  /** New terms, parents first. */
  readonly create: readonly TermRef[]
  /** Terms that the archive has under the same id with another name, address or parent. */
  readonly change: readonly TermRef[]
  /** Terms the archive does not have, whose depth changes because a parent moved. */
  readonly moved: readonly TermRef[]
  /** From the id in the archive to the id in this database. */
  readonly idFor: ReadonlyMap<string, string>
  /** Why a term cannot be restored, by its id. */
  readonly problems: ReadonlyMap<string, string>
}

const place = (term: Pick<TermRef, 'taxonomy' | 'parentId' | 'slug'>) => JSON.stringify([term.taxonomy, term.parentId, term.slug])
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** One term of an archive, or null when it is not one. */
export function readArchiveTerm(value: unknown): TermRef | null {
  if (typeof value !== 'object' || value === null) return null
  const { id, taxonomy, slug, name, parentId = null, depth } = value as Record<string, unknown>
  if (typeof id !== 'string' || !UUID_RE.test(id) || !isText(taxonomy) || !isText(slug) || !isText(name)) return null
  if (parentId !== null && (typeof parentId !== 'string' || !UUID_RE.test(parentId))) return null
  return { id: id.toLowerCase(), taxonomy, slug, name, parentId: parentId?.toLowerCase() ?? null, depth: Number(depth) || 0 }
}

/**
 * Works out what has to be written, before anything is. `replace` takes the terms back to what the archive says.
 * `merge` only adds terms that are missing. Either way a term that is here under another id is used as it is.
 */
export function planTerms(wanted: ReadonlyMap<string, TermRef>, current: readonly TermRef[], mode: ArchiveMode): TermPlan {
  const here = new Map(current.map((term) => [term.id, term]))
  const at = new Map(current.map((term) => [place(term), term.id]))
  const final = new Map(here)
  const written = new Set<string>()
  const idFor = new Map<string, string>()
  const problems = new Map<string, string>()

  const settle = (id: string, levels: number): string | undefined => {
    const known = idFor.get(id)
    if (known !== undefined || problems.has(id)) return known
    const term = wanted.get(id)
    if (!term) return here.has(id) ? id : undefined
    const refuse = (reason: string): undefined => void problems.set(id, reason)
    if (levels > MAX_TERM_DEPTH) return refuse(`is nested deeper than ${MAX_TERM_DEPTH} levels`)
    let parentId: string | null = null
    if (term.parentId !== null) {
      const parent = settle(term.parentId, levels + 1)
      if (problems.has(id)) return undefined
      if (parent === undefined) {
        const reason = problems.get(term.parentId)
        return refuse(reason ? `its parent: ${reason}` : 'its parent is not in the archive and not in this database')
      }
      if (final.get(parent)!.taxonomy !== term.taxonomy) return refuse('its parent belongs to another taxonomy')
      parentId = parent
    }
    const own = here.get(id)
    if (own && own.taxonomy !== term.taxonomy) return refuse(`its id belongs to ${own.taxonomy}/${own.slug} here`)
    const depth = parentId === null ? 0 : final.get(parentId)!.depth + 1
    if (depth > MAX_TERM_DEPTH) return refuse(`is nested deeper than ${MAX_TERM_DEPTH} levels`)
    const next = { ...term, parentId, depth }
    if (!own) {
      const occupant = at.get(place(next))
      if (occupant !== undefined && (mode === 'merge' || !wanted.has(occupant))) {
        idFor.set(id, occupant)
        return occupant
      }
    }
    if (!own || (mode === 'replace' && (own.name !== term.name || place(own) !== place(next)))) {
      written.add(id)
      final.set(id, next)
      if (!own) at.set(place(next), id)
    }
    idFor.set(id, id)
    return id
  }
  for (const id of wanted.keys()) settle(id, 0)

  const create = [...written].filter((id) => !here.has(id)).map((id) => final.get(id)!).sort((a, b) => a.depth - b.depth)
  const changed = new Set([...written].filter((id) => here.has(id)))
  const change: TermRef[] = []
  const moved: TermRef[] = []
  if (mode === 'merge') return { create, change, moved, idFor, problems }

  const taken = new Map<string, string>()
  for (const term of final.values()) {
    const other = taken.get(place(term))
    if (other !== undefined) problems.set(written.has(term.id) ? term.id : other, 'another term has the same address')
    taken.set(place(term), term.id)
  }
  const depthOf = (term: TermRef): number => {
    let depth = 0
    for (let parentId = term.parentId; parentId !== null && depth <= MAX_TERM_DEPTH; depth++) parentId = final.get(parentId)?.parentId ?? null
    return depth
  }
  const taxonomies = new Set([...changed].map((id) => final.get(id)!.taxonomy))
  for (const term of final.values()) {
    if (!taxonomies.has(term.taxonomy)) continue
    const depth = depthOf(term)
    if (depth > MAX_TERM_DEPTH) problems.set(term.id, `is nested deeper than ${MAX_TERM_DEPTH} levels`)
    if (changed.has(term.id)) change.push({ ...term, depth })
    else if (here.has(term.id) && depth !== term.depth) moved.push({ ...term, depth })
  }
  return { create, change, moved, idFor, problems }
}

export async function writeTerms(db: Querier<ContentSchema>, { create, change, moved }: TermPlan): Promise<void> {
  // Terms can swap addresses, so the ones that change give theirs up first.
  for (const { id } of change) await db.update(contentTerms).set({ slug: id }).where(eq(contentTerms.id, id))
  for (const { id, taxonomy, slug, name, parentId, depth } of create) {
    await db.insert(contentTerms).values({ id, taxonomy, slug, name, parentId, depth })
  }
  for (const { id, slug, name, parentId, depth } of change) {
    await db.update(contentTerms).set({ slug, name, parentId, depth }).where(eq(contentTerms.id, id))
  }
  for (const { id, depth } of moved) await db.update(contentTerms).set({ depth }).where(eq(contentTerms.id, id))
}
