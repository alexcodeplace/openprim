import { asc, desc, sql } from 'drizzle-orm'
import { pgTable, timestamp, uuid } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cursorAfter, exactTime, olderThan, readCursor } from './index.js'
import { createPgliteClient } from './postgres/pglite.js'

const ID = '11111111-1111-4111-8111-111111111111'
const cups = pgTable('cups', { id: uuid('id').primaryKey(), createdAt: timestamp('created_at', { withTimezone: true }).notNull() })

describe('the cursor of a list', () => {
  const db = createPgliteClient({ schema: { cups } })
  beforeAll(async () => { await db.execute(sql`CREATE TABLE cups (id uuid PRIMARY KEY, created_at timestamptz NOT NULL)`) })
  afterAll(() => db.$client.close())

  it('comes back as it was, with the time of a Date and with an exact one', () => {
    const createdAt = new Date('2026-02-28T23:59:59.123Z')
    expect(readCursor(cursorAfter({ createdAt, id: ID }))).toEqual({ createdAt, time: '2026-02-28T23:59:59.123Z', id: ID })
    expect(readCursor(cursorAfter({ createdAt: '2026-02-28T23:59:59.123456Z', id: ID }))).toEqual({ createdAt, time: '2026-02-28T23:59:59.123456Z', id: ID })
  })

  it.each([
    undefined, null, 5, '', 'page-2', `|${ID}`, '2026-02-28T23:59:59.123Z', '2026-02-28T23:59:59.123Z|1',
    ...['2026-02-30T00:00:00.000Z', '2026-13-01T00:00:00.000Z', '2026-01-01T24:00:00.000Z', '0000-01-01T00:00:00.000Z', '+033658-09-27T01:46:39.999Z', '2026-02-28', '2026-02-28T23:59:59.1234Z']
      .map((time) => `${time}|${ID}`),
    `2026-02-28T23:59:59.123Z|${ID}x`, `2026-02-28T23:59:59.123Z|${ID}\n`,
  ])('is not %j', (cursor) => {
    expect(readCursor(cursor)).toBeNull()
  })

  it('gives every row once, also when many were made in the same millisecond', async () => {
    // Two rows share each time, and all of them share the millisecond.
    for (let row = 0; row < 8; row += 1) {
      await db.execute(sql`INSERT INTO cups VALUES (gen_random_uuid(), '2026-01-01T00:00:00.123Z'::timestamptz + ${Math.floor(row / 2) * 100} * interval '1 microsecond')`)
    }
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const last = readCursor(cursor)
      const page: { id: string; time: string }[] = await db.select({ id: cups.id, time: exactTime(cups.createdAt) }).from(cups)
        .where(last ? olderThan(cups.createdAt, cups.id, last) : undefined).orderBy(desc(cups.createdAt), desc(cups.id)).limit(1)
      seen.push(...page.map(({ id }) => id))
      cursor = page[0] ? cursorAfter({ createdAt: page[0].time, id: page[0].id }) : null
    } while (cursor)
    const all = await db.select({ id: cups.id }).from(cups).orderBy(asc(cups.createdAt), asc(cups.id))
    expect(seen).toEqual(all.map(({ id }) => id).reverse())
  })
})
