import type { SQL } from 'drizzle-orm'
import { depthIn, MAX_KEY_LENGTH, MAX_TERM_DEPTH, readId, readText, toTerm, type TermRef } from './model.js'
import { freeSlugs, insertTerms, saveDepths, saveTerm } from './term-writes.js'

export type { TermRef } from './model.js'

/** `merge` only adds what is missing. `replace` takes the terms back to what the file says. */
export type ArchiveMode = 'merge' | 'replace'

export interface TermPlan {
  /** New terms, parents first. */
  readonly create: readonly TermRef[]
  /** Terms that the file has under the same id with another name, slug or parent. */
  readonly change: readonly TermRef[]
  /** Terms that the file does not have, whose depth changes because a parent moved. */
  readonly moved: readonly TermRef[]
  /** From the id in the file to the id in this database. */
  readonly idFor: ReadonlyMap<string, string>
  /** Why a term can't be restored, by its id. With `merge`, the plan leaves it out. With `replace`, don't run the plan when there is one. */
  readonly problems: ReadonlyMap<string, string>
}

const place = (term: Pick<TermRef, 'taxonomy' | 'parentId' | 'slug'>) => JSON.stringify([term.taxonomy, term.parentId, term.slug])

/** One term of a file, or null when it is not one. */
export function readArchiveTerm(value: unknown): TermRef | null {
  if (typeof value !== 'object' || value === null) return null
  const term = value as Record<string, unknown>
  const id = readId(term.id), parentId = readId(term.parentId)
  const taxonomy = readText(term.taxonomy, MAX_KEY_LENGTH), slug = readText(term.slug, MAX_KEY_LENGTH), name = readText(term.name)
  if (id === null || taxonomy === null || slug === null || name === null) return null
  if (parentId === null && term.parentId !== null && term.parentId !== undefined) return null
  return { id, taxonomy, slug, name, parentId, depth: Number(term.depth) || 0 }
}

/**
 * Works out what has to be written, before anything is. `wanted` has the terms of the file by their id, and `current` all terms of this
 * database, with `pending` when some belong to an import that is not published yet. A term that is here under another id is used as it is.
 *
 * On PostgreSQL, take the lock `termsLock` of each taxonomy before you read `current`. On D1, check in the batch `termsUnchanged` for all of
 * `current`, and that there are still as many terms. Otherwise a term that somebody adds meanwhile can keep a wrong depth.
 */
export function planTerms(wanted: ReadonlyMap<string, TermRef>, current: readonly (TermRef & { pending?: boolean })[], mode: ArchiveMode): TermPlan {
  const here = new Map(current.map((term) => [term.id, term]))
  const at = new Map(current.map((term) => [place(term), term.id]))
  const final = new Map<string, TermRef>(here)
  const written = new Set<string>()
  const idFor = new Map<string, string>()
  const problems = new Map<string, string>()

  const settle = (id: string, levels: number): string | undefined => {
    const known = idFor.get(id)
    if (known !== undefined || problems.has(id)) return known
    const term = wanted.get(id), own = here.get(id)
    const refuse = (reason: string): undefined => void problems.set(id, reason)
    if (own?.pending) return refuse('its id belongs to an import that is not published yet')
    if (!term) return own ? id : undefined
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
    if (own && own.taxonomy !== term.taxonomy) return refuse(`its id belongs to ${own.taxonomy}/${own.slug} here`)
    const depth = parentId === null ? 0 : final.get(parentId)!.depth + 1
    // With `replace`, one above it can still move up, so that is checked at the end.
    if (mode === 'merge' && depth > MAX_TERM_DEPTH) return refuse(`is nested deeper than ${MAX_TERM_DEPTH} levels`)
    const next = { ...term, parentId, depth }
    if (!own) {
      const occupant = at.get(place(next))
      if (occupant !== undefined && here.get(occupant)?.pending) return refuse('its address belongs to an import that is not published yet')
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

  const taken = new Map<string, string>()
  for (const term of final.values()) {
    const other = taken.get(place(term))
    if (other !== undefined) problems.set(written.has(term.id) ? term.id : other, 'another term has the same address')
    taken.set(place(term), term.id)
  }

  // Only now is it known how deep a term is, because one above it can have moved.
  const depthOf = depthIn(final.values())
  const changed = new Set([...written].flatMap((id) => here.get(id)?.taxonomy ?? []))
  const create: TermRef[] = [], change: TermRef[] = [], moved: TermRef[] = []
  for (const term of final.values()) {
    const isNew = !here.has(term.id)
    if (!isNew && !changed.has(term.taxonomy)) continue
    const depth = depthOf(term), next = { ...toTerm(term), depth }
    if (depth > MAX_TERM_DEPTH) problems.set(term.id, `is nested deeper than ${MAX_TERM_DEPTH} levels`)
    if (isNew) create.push(next)
    else if (written.has(term.id)) change.push(next)
    else if (depth !== term.depth) moved.push(next)
  }
  return { create: create.sort((a, b) => a.depth - b.depth), change, moved, idFor, problems }
}

/** The queries of a plan, in the order in which they have to run. Run them in one transaction or batch. */
export function termWrites({ create, change, moved }: TermPlan): readonly SQL[] {
  // Terms can swap their slugs, so the ones that change give theirs up first.
  return [...freeSlugs(change.map(({ id }) => id)), ...insertTerms(create), ...change.map(saveTerm), ...saveDepths(moved)]
}
