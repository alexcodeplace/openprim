import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '../../db/src/postgres/pglite.js'
import { isReviewsMigrateError, ReviewsMigrateError } from './errors.js'
import { pushReviewsSchema } from './migrate.js'
import { review, reviewsSchema } from './schema.js'

describe('pushReviewsSchema', () => {
  it('throws incompatible-existing-table and leaves an unrelated review table, its rows and dependents intact', async () => {
    const db = createPgliteClient({ schema: reviewsSchema })
    await db.execute(sql`CREATE TABLE review (id serial PRIMARY KEY, body text NOT NULL)`)
    await db.execute(sql`INSERT INTO review (body) VALUES ('great flat'), ('noisy street')`)
    await db.execute(sql`CREATE VIEW review_bodies AS SELECT body FROM review`)

    const error = await pushReviewsSchema(db).then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(error).toBeInstanceOf(ReviewsMigrateError)
    expect(isReviewsMigrateError(error)).toBe(true)
    expect((error as ReviewsMigrateError).detail).toBe('incompatible-existing-table')

    const rows = await db.execute(sql`SELECT id, body FROM review ORDER BY id`)
    expect(rows).toEqual([
      { id: 1, body: 'great flat' },
      { id: 2, body: 'noisy street' },
    ])
    expect(await db.execute(sql`SELECT body FROM review_bodies`)).toHaveLength(2)
  })

  it('creates the table on an empty database and is idempotent', async () => {
    const db = createPgliteClient({ schema: reviewsSchema })
    await pushReviewsSchema(db)
    await db.execute(sql`CREATE UNIQUE INDEX review_user_product_uq ON review (user_id, product_id)`)
    await pushReviewsSchema(db)
    expect(await db.select().from(review)).toEqual([])
    expect(await db.execute(sql`SELECT to_regclass('review_user_product_uq') IS NULL AS removed`))
      .toEqual([{ removed: true }])
  })

  it('ignores a review table in another schema', async () => {
    const db = createPgliteClient({ schema: reviewsSchema })
    await db.execute(sql`CREATE SCHEMA legacy`)
    await db.execute(sql`CREATE TABLE legacy.review (id serial PRIMARY KEY, body text)`)
    await db.execute(sql`CREATE UNIQUE INDEX review_user_product_uq ON legacy.review (id)`)
    await db.execute(sql`SET search_path TO public, legacy`)
    await pushReviewsSchema(db)
    expect(await db.select().from(review)).toEqual([])
    expect(await db.execute(sql`SELECT to_regclass('legacy.review_user_product_uq') IS NOT NULL AS retained`))
      .toEqual([{ retained: true }])
  })
})
