import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bothDatabases } from './d1-harness.js'
import { pushSchema } from './push-schema.js'
import { taxonomyAssignments, taxonomyD1Sql, taxonomyMigrationSql, taxonomyTerms } from './schema.js'

describe.each(await bothDatabases())('the tables on %s', (_name, { db, teardown }) => {
  beforeAll(async () => {
    await pushSchema(db)
    await pushSchema(db) // can run again
  })
  afterAll(() => teardown())
  const id = () => crypto.randomUUID()

  it('keep what Drizzle writes', async () => {
    const [music, jazz] = [id(), id()]
    await db.insert(taxonomyTerms).values({ id: music, taxonomy: 'category', slug: 'music', name: 'Music' })
    await db.insert(taxonomyTerms).values({ id: jazz, taxonomy: 'category', slug: 'jazz', name: 'Jazz', parentId: music, depth: 1, importId: 'import-1', pending: true })
    await db.insert(taxonomyAssignments).values({ entityType: 'post', entityId: 'post-1', termId: jazz })

    const [first] = await db.select().from(taxonomyTerms).where(eq(taxonomyTerms.id, music))
    expect(first).toMatchObject({ slug: 'music', parentId: null, depth: 0, importId: null })
    expect(Boolean(first!.pending)).toBe(false)
    expect(Date.now() - first!.createdAt.getTime()).toBeLessThan(60_000)
    const [second] = await db.select().from(taxonomyTerms).where(eq(taxonomyTerms.id, jazz))
    expect(second).toMatchObject({ parentId: music, depth: 1, importId: 'import-1' })
    expect(Boolean(second!.pending)).toBe(true)
  })

  it('take a slug once at each place, and the top is a place too', async () => {
    const add = (slug: string, parentId: string | null = null, taxonomy = 'place') => {
      const term = { id: id(), taxonomy, slug, name: slug, parentId }
      return db.insert(taxonomyTerms).values(term).then(() => term.id)
    }
    const europe = await add('europe')
    await add('paris', europe)
    await add('paris')
    await add('europe', null, 'other')
    await expect(add('europe')).rejects.toThrow()
    await expect(add('paris', europe)).rejects.toThrow()
  })

  it('keep a term that has others below it, and take the assignments of a deleted one along', async () => {
    const [parent, child] = [id(), id()]
    await db.insert(taxonomyTerms).values({ id: parent, taxonomy: 'delete', slug: 'parent', name: 'Parent' })
    await db.insert(taxonomyTerms).values({ id: child, taxonomy: 'delete', slug: 'child', name: 'Child', parentId: parent, depth: 1 })
    await db.insert(taxonomyAssignments).values({ entityType: 'post', entityId: 'post-2', termId: child })
    await expect(db.delete(taxonomyTerms).where(eq(taxonomyTerms.id, parent)).then(() => 'deleted')).rejects.toThrow()
    await db.delete(taxonomyTerms).where(eq(taxonomyTerms.id, child))
    expect(await db.select().from(taxonomyAssignments).where(eq(taxonomyAssignments.termId, child))).toEqual([])
    await expect(db.insert(taxonomyAssignments).values({ entityType: 'post', entityId: 'post-2', termId: child }).then(() => 'saved')).rejects.toThrow()
  })
})

it('gives the statements for a migration file, too', () => {
  for (const table of ['taxonomy_terms', 'taxonomy_assignments']) {
    expect(taxonomyMigrationSql()).toContain(`CREATE TABLE IF NOT EXISTS ${table}`)
    expect(taxonomyD1Sql().filter((statement) => statement.startsWith(`CREATE TABLE IF NOT EXISTS ${table}`))).toHaveLength(1)
  }
})
