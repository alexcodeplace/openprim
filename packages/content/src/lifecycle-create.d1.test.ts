import { Miniflare } from 'miniflare'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { d1, isD1BatchError } from '@openprim/db/d1'
import { createContentEntry, prepareCreateContentEntryD1, type ContentCreateEntryInput, type ContentD1CreateDependencies } from './lifecycle.js'
import type { ContentEntry } from './model.js'
import { defineContentType } from './registry.js'
import { defineContentStatus } from './status.js'
import { admin, bookType, lifecycleFixture, writeDeps } from './lifecycle.test-helpers.js'
import { pushSchema } from './tables.js'

const workers: Miniflare[] = []
const stamp = '2026-08-23T06:00:00.000Z'
const input: ContentCreateEntryInput = {
  operationId: 'create:one', type: 'book', slug: 'one', title: '  First book  ',
  body: '<p>Safe</p><script>remove me</script>', templateKey: 'default', menuOrder: 5,
  commentStatus: 'closed', pingStatus: 'closed', sticky: true, format: 'standard', excerpt: 'Intro',
}
const draft = {
  label: 'Draft', published: false, internal: false, excludeFromSearch: true, publiclyQueryable: false,
  showInAdminAll: true, showInAdminStatusFilter: true, dateLabel: 'lastModified', transitionInput: 'none',
} as const

afterEach(async () => {
  await Promise.all(workers.splice(0).map(worker => worker.dispose()))
})

async function fixture(initial = 'draft') {
  const worker = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok") } }',
    d1Databases: ['DB'],
  })
  workers.push(worker)
  const client = d1(await worker.getD1Database('DB'))
  const base = [
    'CREATE TABLE setup_outbox (id TEXT PRIMARY KEY, operation_id TEXT NOT NULL, kind TEXT NOT NULL, entry_id TEXT NOT NULL)',
    'CREATE TABLE active_creators (id TEXT PRIMARY KEY)',
  ]
  await pushSchema(client as never)
  for (const statement of base) await client.execute(sql.raw(statement))
  const addStatus = async (key: string) => {
    const definition = defineContentStatus({ ...draft, key, label: key })
    await client.execute(sql`INSERT INTO content_status_definitions
      (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
      VALUES (${key}, 'code', 1, 1, 1, ${key + '-hash'}, ${JSON.stringify(definition)}, ${stamp}, ${stamp})`)
  }
  const definition = defineContentType({ ...bookType(), statusKeys: undefined, taxonomies: ['topic'] })
  await client.execute(sql`INSERT INTO content_type_definitions
    (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
    VALUES ('book', 'code', 1, 1, 1, 'book-hash', ${JSON.stringify(definition)}, ${stamp}, ${stamp})`)
  await addStatus(initial)
  await client.execute(sql`INSERT INTO taxonomy_terms (id, taxonomy, slug, name, parent_id, depth, created_at) VALUES ('topic-1', 'topic', 'news', 'News', NULL, 0, ${stamp})`)
  await client.execute(sql`INSERT INTO active_creators VALUES (${admin.userId})`)
  return { client, addStatus }
}

const deps: ContentD1CreateDependencies = {
  ...writeDeps(),
  prepareEffects: (db, events) => events.map(event => db.prepare(sql`INSERT INTO setup_outbox VALUES
    (${event.id}, ${event.operationId}, ${event.kind}, ${event.entryId})`)),
}

function entryShape(entry: ContentEntry) {
  const { id: _id, createdAt: _created, updatedAt: _updated, ...shape } = entry
  return shape
}

describe('prepareCreateContentEntryD1', () => {
  it('replays a body at the bound and rejects body changes after preparation', async () => {
    const { client } = await fixture()
    const body = 'a'.repeat(1_000_000)
    const submitted = { ...input, body }
    const creation = await prepareCreateContentEntryD1(client, submitted, admin, deps)
    await client.batch(creation.items)
    const replay = await prepareCreateContentEntryD1(client, submitted, admin, deps)
    expect(replay.result.replayed).toBe(true)
    expect(replay.result.entry.body).toBe(body)
    await client.batch(replay.items)

    const stale = await prepareCreateContentEntryD1(client, submitted, admin, deps)
    await client.execute(sql`UPDATE content_entries SET body = 'changed' WHERE id = ${creation.result.entry.id}`)
    await expect(client.batch(stale.items)).rejects.toSatisfy(isD1BatchError)
    expect(await client.execute(sql`SELECT id FROM setup_outbox`)).toHaveLength(1)
  })

  it('matches callback defaults and commits the generated row, native terms, event and receipt together', async () => {
    const [{ client }, postgres] = await Promise.all([fixture(), lifecycleFixture()])
    try {
      const reference = await postgres.db.transaction(tx => createContentEntry(tx, input, admin, writeDeps()))
      const contribution = await prepareCreateContentEntryD1(client, { ...input, termIds: ['topic-1'] }, admin, deps)
      const { entry } = contribution.result
      expect(entryShape(entry)).toEqual({
        ...entryShape(reference),
        terms: [{ id: 'topic-1', taxonomy: 'topic', slug: 'news', name: 'News', parentId: null, depth: 0 }],
      })
      expect(entry).toMatchObject({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), body: '<p>Safe</p>', title: 'First book' })
      expect(entry.createdAt.getTime()).toBe(entry.updatedAt.getTime())
      expect(await client.execute(sql`SELECT id FROM content_entries`)).toEqual([])
      await client.batch(contribution.items)
      expect(await client.execute(sql`SELECT id, title, body, status, author, template_key FROM content_entries`))
        .toEqual([{ id: entry.id, title: entry.title, body: entry.body, status: entry.status, author: admin.userId, template_key: 'default' }])
      expect(await client.execute(sql`SELECT entity_type, entity_id, term_id FROM taxonomy_assignments`))
        .toEqual([{ entity_type: 'content', entity_id: entry.id, term_id: 'topic-1' }])
      expect(await client.execute(sql`SELECT operation_id, kind, entry_id FROM setup_outbox`))
        .toEqual([{ operation_id: input.operationId, kind: 'written', entry_id: entry.id }])
      expect(await client.execute(sql`SELECT operation_id, kind, entry_id FROM content_lifecycle_journal`))
        .toEqual([{ operation_id: input.operationId, kind: 'content:create', entry_id: entry.id }])

      const replay = await prepareCreateContentEntryD1(client, { ...input, termIds: ['topic-1'] }, admin, deps)
      expect(replay.result).toEqual({ entry, replayed: true })
      await client.batch(replay.items)
      expect(await client.execute(sql`SELECT id FROM setup_outbox`)).toHaveLength(1)
      await expect(prepareCreateContentEntryD1(client, { ...input, title: 'Different' }, admin, deps))
        .rejects.toMatchObject({ code: 'operation-conflict' })
      await expect(prepareCreateContentEntryD1(client, { ...input, termIds: ['topic-1'] }, { ...admin, userId: 'other' }, deps))
        .rejects.toMatchObject({ code: 'access-denied' })

      await postgres.db.execute(sql`UPDATE content_entries SET visibility = 'private' WHERE id = ${reference.id}`)
      const canCreateAndRead = { ...admin, capabilities: ['create', 'read'] }
      await expect(postgres.db.transaction(tx => createContentEntry(tx, input, canCreateAndRead, writeDeps())))
        .rejects.toMatchObject({ code: 'access-denied' })
      const privateParentInput = { ...input, operationId: 'create:child', slug: 'child', parentId: reference.id }
      await expect(postgres.db.transaction(tx => createContentEntry(tx, privateParentInput, canCreateAndRead, writeDeps())))
        .rejects.toMatchObject({ code: 'invalid-parent' })
    } finally {
      await postgres.stop()
    }
  }, 90_000)

  it('rejects unavailable types before parent lookup and reauthorizes a protected replay', async () => {
    const { client } = await fixture()
    const queries: SQLWrapper[] = []
    const observed = {
      prepare: client.prepare,
      execute: <Row extends Record<string, unknown>>(statement: SQLWrapper) => {
        queries.push(statement)
        return client.execute<Row>(statement)
      },
    }
    const none = { userId: 'other', capabilities: [] }
    await expect(prepareCreateContentEntryD1(observed, { ...input, parentId: 'missing' }, none, deps))
      .rejects.toMatchObject({ code: 'access-denied', detail: 'content type is unavailable' })
    expect(queries).toHaveLength(1)
    await expect(prepareCreateContentEntryD1(client, { ...input, type: 'unknown' }, none, deps))
      .rejects.toMatchObject({ code: 'access-denied', detail: 'content type is unavailable' })

    const planned = await prepareCreateContentEntryD1(client, input, admin, deps)
    await client.batch(planned.items)
    const { id } = planned.result.entry
    const canCreateAndRead = { ...admin, capabilities: ['create', 'read'] }
    const replay = await prepareCreateContentEntryD1(client, input, canCreateAndRead, deps)
    await client.execute(sql`INSERT INTO content_password_credentials
      (entry_id, credential_version, credential, created_at, updated_at) VALUES (${id}, 'v1', 'private', ${stamp}, ${stamp})`)
    await expect(client.batch(replay.items)).rejects.toSatisfy(isD1BatchError)
    await expect(prepareCreateContentEntryD1(client, input, canCreateAndRead, deps))
      .rejects.toMatchObject({ code: 'access-denied', detail: 'content is unavailable' })
    expect(await client.execute(sql`SELECT id FROM setup_outbox`)).toHaveLength(1)
  })

  it('rejects a newly preferred status and stale or inaccessible parent evidence', async () => {
    const { client, addStatus } = await fixture('pending')
    const planned = await prepareCreateContentEntryD1(client, input, admin, deps)
    expect(planned.result.entry.status).toBe('pending')
    await addStatus('draft')
    await expect(client.batch(planned.items)).rejects.toSatisfy(isD1BatchError)
    expect(await client.execute(sql`SELECT id FROM content_entries`)).toEqual([])

    const parent = await prepareCreateContentEntryD1(client, { ...input, operationId: 'parent', slug: 'parent' }, admin, deps)
    await client.batch(parent.items)
    const childInput = { ...input, parentId: parent.result.entry.id }
    const child = await prepareCreateContentEntryD1(client, childInput, admin, deps)
    await client.execute(sql`UPDATE content_entries SET visibility = 'private' WHERE id = ${childInput.parentId}`)
    await expect(client.batch(child.items)).rejects.toSatisfy(isD1BatchError)
    const reader = { userId: 'writer', capabilities: ['create', 'read'] }
    for (const parentId of [childInput.parentId, 'missing']) {
      await expect(prepareCreateContentEntryD1(client, { ...childInput, parentId }, reader, deps))
        .rejects.toMatchObject({ code: 'invalid-parent', message: expect.stringContaining('parent is unavailable') })
    }
    expect(await client.execute(sql`SELECT slug FROM content_entries`)).toEqual([{ slug: 'parent' }])
    expect(await client.execute(sql`SELECT operation_id FROM setup_outbox`)).toEqual([{ operation_id: 'parent' }])
  })

  it('lets just one prepared create claim a slug and returns the canonical conflict on the next attempt', async () => {
    const { client } = await fixture()
    const [first, second] = await Promise.all([
      prepareCreateContentEntryD1(client, input, admin, deps),
      prepareCreateContentEntryD1(client, { ...input, operationId: 'create:other' }, admin, deps),
    ])
    const results = await Promise.allSettled([client.batch(first.items), client.batch(second.items)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
    await expect(prepareCreateContentEntryD1(client, { ...input, operationId: 'create:third' }, admin, deps))
      .rejects.toMatchObject({ code: 'conflict', field: 'slug' })
    expect(await client.execute(sql`SELECT slug FROM content_entries`)).toEqual([{ slug: 'one' }])
    expect(await client.execute(sql`SELECT id FROM setup_outbox`)).toHaveLength(1)
    expect(await client.execute(sql`SELECT id FROM content_lifecycle_journal`)).toHaveLength(1)
  })

  it('fails closed for missing or revoked host authority and rolls back a late effect', async () => {
    const { client } = await fixture()
    const delegated = { ...input, author: 'writer', termIds: ['topic-1'] }
    await expect(prepareCreateContentEntryD1(client, delegated, admin, deps))
      .rejects.toMatchObject({ code: 'capability-unavailable' })
    const guarded: ContentD1CreateDependencies = {
      ...deps,
      prepareAuthority: (db, ctx) => [db.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM active_creators WHERE id = ${ctx.actor.userId})
        THEN 1 ELSE json_extract('not-json', '$') END`)],
    }
    const authorized = await prepareCreateContentEntryD1(client, delegated, admin, guarded)
    await client.execute(sql`DELETE FROM active_creators`)
    await expect(client.batch(authorized.items)).rejects.toSatisfy(isD1BatchError)

    await client.execute(sql`INSERT INTO active_creators VALUES (${admin.userId})`)
    const lateFailure = await prepareCreateContentEntryD1(client, delegated, admin, {
      ...guarded,
      async prepareEffects(db, events) {
        return [...await deps.prepareEffects!(db, events), db.prepare(sql`SELECT json_extract('not-json', '$')`)]
      },
    })
    await expect(client.batch(lateFailure.items)).rejects.toSatisfy(isD1BatchError)
    for (const table of ['content_entries', 'taxonomy_assignments', 'setup_outbox', 'content_lifecycle_journal']) {
      expect(await client.execute(sql`SELECT * FROM ${sql.identifier(table)}`)).toEqual([])
    }
  })

  it('takes many statements of the app into the same batch', async () => {
    const { client } = await fixture()
    const creation = await prepareCreateContentEntryD1(client, input, admin, {
      ...deps,
      prepareEffects: (db, [event]) => Array.from({ length: 120 }, (_, n) => db.prepare(sql`INSERT INTO setup_outbox VALUES (${`${event!.id}-${n}`}, ${event!.operationId}, ${event!.kind}, ${event!.entryId})`)),
    })
    await client.batch(creation.items)
    expect(await client.execute(sql`SELECT COUNT(*) AS count FROM setup_outbox`)).toEqual([{ count: 120 }])
  })
})
