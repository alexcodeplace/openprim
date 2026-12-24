import { Miniflare } from 'miniflare'
import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { createD1Client, isD1BatchError } from '@openprim/db/sqlite/d1'
import { admin, bookType, writeDeps } from './lifecycle.test-helpers.js'
import { preparePermanentContentDeleteD1 } from './hierarchy.js'
import { defineContentType, resolveContentType } from './registry.js'
import { defineContentStatus, resolveContentStatus } from './status.js'
import { prepareApplyPermanentContentDeleteD1, prepareContentCommandD1, prepareContentRevisionD1, prepareRestoreContentRevisionD1, type ContentD1PermanentDeleteDependencies } from './lifecycle.js'
import type { ContentEntry } from './model.js'
import type { ContentPrincipal } from './authz.js'

const workers: Miniflare[] = []
afterEach(async () => { await Promise.all(workers.splice(0).map((worker) => worker.dispose())) })

async function fixture() {
  const worker = new Miniflare({ modules: true, script: 'export default { fetch(){ return new Response("ok") } }', d1Databases: ['DB'] })
  workers.push(worker)
  const binding = await worker.getD1Database('DB')
  await binding.exec(`
    CREATE TABLE content_type_definitions (key TEXT PRIMARY KEY, origin TEXT NOT NULL, version INTEGER NOT NULL, active INTEGER NOT NULL, current_revision INTEGER NOT NULL, canonical_hash TEXT NOT NULL, definition TEXT NOT NULL, shadowed_db_version INTEGER);
    CREATE TABLE content_status_definitions (key TEXT PRIMARY KEY, origin TEXT NOT NULL, version INTEGER NOT NULL, active INTEGER NOT NULL, current_revision INTEGER NOT NULL, canonical_hash TEXT NOT NULL, definition TEXT NOT NULL, shadowed_db_version INTEGER);
    CREATE TABLE content_entries (id TEXT PRIMARY KEY, slug TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, visibility TEXT NOT NULL, published_at TEXT, author TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, parent_id TEXT, menu_order INTEGER NOT NULL, template_key TEXT, excerpt TEXT NOT NULL, featured_media TEXT, comment_status TEXT NOT NULL, ping_status TEXT NOT NULL, sticky INTEGER NOT NULL, format TEXT, deleted_at TEXT, last_edited_by TEXT NOT NULL, type_definition_revision INTEGER NOT NULL, status_definition_revision INTEGER NOT NULL);
    CREATE TABLE content_password_credentials (entry_id TEXT PRIMARY KEY, credential_version TEXT NOT NULL, credential TEXT NOT NULL);
    CREATE TABLE content_terms (id TEXT PRIMARY KEY, taxonomy TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL, parent_id TEXT, depth INTEGER NOT NULL);
    CREATE TABLE content_entry_terms (entry_id TEXT NOT NULL, term_id TEXT NOT NULL, PRIMARY KEY(entry_id,term_id));
    CREATE TABLE content_revisions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, entry_id TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, slug TEXT NOT NULL, type TEXT NOT NULL, term_ids TEXT NOT NULL, snapshot TEXT, editor TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE content_tombstones (id TEXT PRIMARY KEY, entry_id TEXT NOT NULL, operation_id TEXT NOT NULL, type_key TEXT NOT NULL, type_definition_revision INTEGER NOT NULL, status_key TEXT NOT NULL, status_definition_revision INTEGER NOT NULL, snapshot TEXT NOT NULL, deleted_at TEXT NOT NULL, UNIQUE(operation_id, entry_id));
    CREATE TABLE content_lifecycle_journal (id TEXT PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, state TEXT NOT NULL, entry_id TEXT, payload TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE delete_outbox (id TEXT PRIMARY KEY, kind TEXT NOT NULL, entry_id TEXT NOT NULL);
  `)
  const client = createD1Client(binding as never)
  const typeDefinition = defineContentType({ ...bookType(), statusKeys: ['draft', 'published', 'scheduled', 'trashed'] })
  const statusDefinition = defineContentStatus({ key: 'draft', label: 'Draft', published: false, internal: false, excludeFromSearch: true, publiclyQueryable: false, showInAdminAll: true, showInAdminStatusFilter: true, dateLabel: 'lastModified', transitionInput: 'none' })
  const now = '2026-08-23T06:00:00.000Z'
  await binding.prepare('INSERT INTO content_type_definitions (key,origin,version,active,current_revision,canonical_hash,definition) VALUES (?,?,?,?,?,?,?)').bind('book','code',1,1,1,'a'.repeat(64),JSON.stringify(typeDefinition)).run()
  await binding.prepare('INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition) VALUES (?,?,?,?,?,?,?)').bind('draft','code',1,1,1,'b'.repeat(64),JSON.stringify(statusDefinition)).run()
  for (const definition of [
    defineContentStatus({ ...statusDefinition, key: 'published', label: 'Published', published: true,
      excludeFromSearch: false, publiclyQueryable: true, dateLabel: 'published', transitionInput: 'publishedAt' }),
    defineContentStatus({ ...statusDefinition, key: 'scheduled', label: 'Scheduled', dateLabel: 'scheduled', transitionInput: 'scheduleAt' }),
    defineContentStatus({ ...statusDefinition, key: 'trashed', label: 'Trash', internal: true, showInAdminAll: false, showInAdminStatusFilter: false }),
  ]) {
    await binding.prepare('INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition) VALUES (?,?,?,?,?,?,?)')
      .bind(definition.key, 'code', 1, 1, 1, definition.key, JSON.stringify(definition)).run()
  }
  await binding.prepare('INSERT INTO content_entries VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind('entry-1','book','book','Title','Body','draft','public',null,'author-1',now,now,null,0,null,'',null,'open','open',0,null,null,'author-1',1,1).run()
  await binding.prepare('INSERT INTO content_terms VALUES (?,?,?,?,?,?)').bind('term-1','topic','one','One',null,0).run()
  await binding.prepare('INSERT INTO content_entry_terms VALUES (?,?)').bind('entry-1','term-1').run()
  const [type, status] = await Promise.all([resolveContentType(client, 'book'), resolveContentStatus(client, 'draft')])
  const entry: ContentEntry = Object.freeze({ id:'entry-1', slug:'book', type:'book', title:'Title', body:'Body', status:'draft', visibility:'public', publishedAt:null, author:'author-1', terms:[Object.freeze({id:'term-1',taxonomy:'topic',slug:'one',name:'One',parentId:null,depth:0})], createdAt:new Date(now), updatedAt:new Date(now), parentId:null, menuOrder:0, templateKey:null, excerpt:'', featuredMedia:null, commentStatus:'open', pingStatus:'open', passwordProtected:false, sticky:false, format:null, deletedAt:null, lastEditedBy:'author-1', typeDefinitionRevision:1, statusDefinitionRevision:1 })
  const principal: ContentPrincipal = Object.freeze({ id:'author-1', capabilities:new Set<string>(['edit_own']) })
  return { client, entry, type, status, principal }
}

describe('prepareContentRevisionD1', () => {
  it('authorizes caller-held evidence before any content lookup', async () => {
    const { client, entry, type, status } = await fixture()
    let reads = 0
    const denied: ContentPrincipal = Object.freeze({ id:'author-1', capabilities:new Set<string>() })
    await expect(prepareContentRevisionD1({ prepare: client.prepare, execute: async (query) => { reads += 1; return client.execute(query) } }, { entry, type, status }, denied)).rejects.toMatchObject({ name:'ContentAuthorizationError' })
    expect(reads).toBe(0)
  })

  it('aborts the host batch when term assignments drift after preparation', async () => {
    const { client, entry, type, status, principal } = await fixture()
    const contribution = await prepareContentRevisionD1(client, { entry, type, status }, principal)
    await client.execute(sql`DELETE FROM content_entry_terms WHERE entry_id=${entry.id} AND term_id='term-1'`)
    await client.execute(sql`INSERT INTO content_terms (id,taxonomy,slug,name,parent_id,depth) VALUES ('term-2','topic','two','Two',NULL,0)`)
    await client.execute(sql`INSERT INTO content_entry_terms (entry_id,term_id) VALUES (${entry.id},'term-2')`)
    await expect(client.batch(contribution.items)).rejects.toSatisfy(isD1BatchError)
    expect(await client.execute(sql`SELECT id FROM content_revisions`)).toEqual([])
  })
})

describe('D1 permanent hierarchy deletion', () => {
  async function hierarchyFixture() {
    const { client, entry } = await fixture()
    const childId = 'entry-child'
    await client.execute(sql`INSERT INTO content_entries
      (id, slug, type, title, body, status, visibility, author, created_at, updated_at, parent_id, menu_order,
        excerpt, comment_status, ping_status, sticky, last_edited_by, type_definition_revision, status_definition_revision)
      VALUES (${childId}, 'child', 'book', 'Child', '', 'draft', 'public', 'author-1', ${entry.createdAt.toISOString()},
        ${entry.updatedAt.toISOString()}, ${entry.id}, 0, '', 'open', 'open', 0, 'author-1', 1, 1)`)
    const selection = [{ id: entry.id, expectedUpdatedAt: entry.updatedAt }]
    return { client, entry, childId, selection }
  }

  const deps: ContentD1PermanentDeleteDependencies = {
    prepareEffects: (db, events) => events.map((event) => db.prepare(sql`INSERT INTO delete_outbox VALUES
      (${event.id}, ${event.kind}, ${event.entryId})`)),
  }

  it('checks child authority and commits tombstone, reparenting, effects, and replay together', async () => {
    const { client, entry, childId, selection } = await hierarchyFixture()
    const deleteOnly = { id: 'author-1', capabilities: new Set(['delete_own']) }
    await expect(preparePermanentContentDeleteD1(client, selection, deleteOnly))
      .rejects.toMatchObject({ code: 'access-denied' })
    const plan = await preparePermanentContentDeleteD1(client, selection, admin)
    expect(plan.reparent).toMatchObject([{ childId, fromParentId: entry.id, toParentId: null }])
    const contribution = await prepareApplyPermanentContentDeleteD1(client, plan, 'd1:delete', admin, deps)
    expect(await client.execute(sql`SELECT id FROM content_tombstones`)).toEqual([])
    await client.batch(contribution.items)
    expect(await client.execute(sql`SELECT id, parent_id FROM content_entries`)).toEqual([{ id: childId, parent_id: null }])
    expect(await client.execute(sql`SELECT id, entry_id FROM content_tombstones`))
      .toEqual([{ id: contribution.result[0]?.parentDeletionRevisionId, entry_id: entry.id }])
    expect(await client.execute(sql`SELECT kind, entry_id FROM delete_outbox ORDER BY kind`)).toEqual([
      { kind: 'deleted', entry_id: entry.id }, { kind: 'reparented', entry_id: childId },
    ])
    const replay = await prepareApplyPermanentContentDeleteD1(client, plan, 'd1:delete', admin, deps)
    expect(replay.result).toEqual(contribution.result)
    await client.batch(replay.items)
    await expect(prepareApplyPermanentContentDeleteD1(client, plan, 'd1:delete', { ...admin, capabilities: new Set() }, deps))
      .rejects.toMatchObject({ code: 'access-denied' })
  })

  it('rolls back on child drift and on the final host contribution failing', async () => {
    const { client, entry, childId, selection } = await hierarchyFixture()
    const stalePlan = await preparePermanentContentDeleteD1(client, selection, admin)
    const stale = await prepareApplyPermanentContentDeleteD1(client, stalePlan, 'd1:stale', admin, deps)
    await client.execute(sql`UPDATE content_entries SET author = 'other' WHERE id = ${childId}`)
    await expect(client.batch(stale.items)).rejects.toSatisfy(isD1BatchError)

    const authorityPlan = await preparePermanentContentDeleteD1(client, selection, admin)
    const authority = await prepareApplyPermanentContentDeleteD1(client, authorityPlan, 'd1:authority', admin, deps)
    await client.execute(sql`UPDATE content_type_definitions SET version = version + 1 WHERE key = 'book'`)
    await expect(client.batch(authority.items)).rejects.toSatisfy(isD1BatchError)

    const plan = await preparePermanentContentDeleteD1(client, selection, admin)
    const failing = await prepareApplyPermanentContentDeleteD1(client, plan, 'd1:rollback', admin, {
      async prepareEffects(db, events) {
        return [...await deps.prepareEffects!(db, events), db.prepare(sql`SELECT json_extract('not-json', '$')`)]
      },
    })
    await expect(client.batch(failing.items)).rejects.toSatisfy(isD1BatchError)
    expect(await client.execute(sql`SELECT id, parent_id FROM content_entries ORDER BY id`)).toEqual([
      { id: entry.id, parent_id: null }, { id: childId, parent_id: entry.id },
    ])
    expect(await client.execute(sql`SELECT id FROM content_tombstones`)).toEqual([])
    expect(await client.execute(sql`SELECT id FROM delete_outbox`)).toEqual([])
    expect(await client.execute(sql`SELECT operation_id FROM content_lifecycle_journal`)).toEqual([])
  })

  it('finds the nearest surviving ancestor of a selected chain and refuses cycles', async () => {
    const { client, entry, childId } = await hierarchyFixture()
    const stamp = entry.updatedAt.toISOString()
    async function add(id: string, parent: string | null): Promise<void> {
      await client.execute(sql`INSERT INTO content_entries
        (id, slug, type, title, body, status, visibility, author, created_at, updated_at, parent_id, menu_order,
          excerpt, comment_status, ping_status, sticky, last_edited_by, type_definition_revision, status_definition_revision)
        VALUES (${id}, ${id}, 'book', ${id}, '', 'draft', 'public', 'author-1', ${stamp}, ${stamp}, ${parent},
          0, '', 'open', 'open', 0, 'author-1', 1, 1)`)
    }
    await add('root', null)
    await add('grandchild', childId)
    await client.execute(sql`UPDATE content_entries SET parent_id = 'root' WHERE id = ${entry.id}`)
    const selection = [entry.id, childId].map((id) => ({ id, expectedUpdatedAt: entry.updatedAt }))

    await client.execute(sql`UPDATE content_entries SET parent_id = 'grandchild' WHERE id = 'root'`)
    await expect(preparePermanentContentDeleteD1(client, selection, admin)).rejects.toMatchObject({ code: 'cycle' })
    await client.execute(sql`UPDATE content_entries SET parent_id = NULL WHERE id = 'root'`)

    const plan = await preparePermanentContentDeleteD1(client, selection, admin)
    expect(plan.reparent).toMatchObject([{ childId: 'grandchild', fromParentId: childId, toParentId: 'root' }])
    const prepared = await prepareApplyPermanentContentDeleteD1(client, plan, 'd1:chain', admin, deps)
    await client.batch(prepared.items)
    expect(await client.execute(sql`SELECT id, parent_id FROM content_entries ORDER BY id`)).toEqual([
      { id: 'grandchild', parent_id: 'root' }, { id: 'root', parent_id: null },
    ])
  })
})

describe('D1 content commands', () => {
  const deps = {
    ...writeDeps(),
    prepareEffects(db: Parameters<NonNullable<ContentD1PermanentDeleteDependencies['prepareEffects']>>[0], events: Parameters<NonNullable<ContentD1PermanentDeleteDependencies['prepareEffects']>>[1]) {
      return events.map((event) => db.prepare(sql`INSERT INTO delete_outbox VALUES (${event.id}, ${event.kind}, ${event.entryId})`))
    },
  }

  it('binds a restored revision to the D1 command and captures an undo parent atomically', async () => {
    const { client, entry } = await fixture()
    await client.execute(sql`UPDATE content_type_definitions SET definition = json_set(definition, '$.taxonomies', json('["topic"]'))
      WHERE key = 'book'`)
    const saved = await prepareContentCommandD1(client, entry.id, {
      patch: { title: 'Current' }, expectedUpdatedAt: entry.updatedAt, operationId: 'command:restore:seed',
    }, admin, deps)
    await client.batch(saved.items)
    await client.execute(sql`CREATE TABLE fixture_authors (id TEXT PRIMARY KEY)`)
    await client.execute(sql`INSERT INTO fixture_authors VALUES (${entry.author})`)
    const sourceId = saved.result.revisionIds[0]!
    const restoreDeps = {
      ...deps,
      prepareAuthority: (db: Pick<typeof client, 'prepare'>) => [db.prepare(sql`SELECT CASE WHEN
        EXISTS (SELECT 1 FROM fixture_authors WHERE id = ${entry.author})
        THEN 1 ELSE json_extract('author-unavailable', '$') END AS ok`)],
    }
    const input = { expectedUpdatedAt: saved.result.entry.updatedAt, operationId: 'command:restore' }
    const restoration = await prepareRestoreContentRevisionD1(client, entry.id, sourceId, input, admin, restoreDeps)
    await client.execute(sql`UPDATE content_revisions SET title = 'Source changed' WHERE id = ${sourceId}`)
    await expect(client.batch(restoration.items)).rejects.toSatisfy(isD1BatchError)
    expect(await client.execute(sql`SELECT title FROM content_entries`)).toEqual([{ title: 'Current' }])
    expect(await client.execute(sql`SELECT id FROM content_revisions`)).toEqual([{ id: sourceId }])

    await client.execute(sql`UPDATE content_revisions SET title = 'Title' WHERE id = ${sourceId}`)
    await client.batch(restoration.items)
    expect(await client.execute(sql`SELECT title FROM content_entries`)).toEqual([{ title: 'Title' }])
    expect(await client.execute(sql`SELECT id, title FROM content_revisions ORDER BY seq`)).toEqual([
      { id: sourceId, title: 'Title' }, { id: restoration.result.revisionIds[0], title: 'Current' },
    ])
    const replay = await prepareRestoreContentRevisionD1(client, entry.id, sourceId, input, admin, restoreDeps)
    expect(replay.result).toEqual({ ...restoration.result, replayed: true })
    await client.batch(replay.items)
    const differentSource = 'different-source'
    await client.execute(sql`INSERT INTO content_revisions (id, entry_id, title, body, slug, type, term_ids, snapshot, editor, created_at)
      SELECT ${differentSource}, entry_id, title, body, slug, type, term_ids, snapshot, editor, created_at
      FROM content_revisions WHERE id = ${sourceId}`)
    await expect(prepareRestoreContentRevisionD1(client, entry.id, differentSource, input, admin, restoreDeps))
      .rejects.toMatchObject({ code: 'operation-conflict' })
    await expect(prepareRestoreContentRevisionD1(client, entry.id, sourceId, input, { ...admin, capabilities: new Set() }, restoreDeps))
      .rejects.toMatchObject({ code: 'access-denied' })
  })

  it('restores a Blocks type without enabling or overwriting dormant content features', async () => {
    const { client, entry } = await fixture()
    await client.execute(sql`UPDATE content_type_definitions SET definition = json_set(definition,
      '$.supports', json('["title","editor","blocks","revisions"]'), '$.taxonomies', json('["topic"]'))
      WHERE key = 'book'`)
    await client.execute(sql`UPDATE content_entries SET excerpt = 'Historic excerpt', format = 'historic' WHERE id = ${entry.id}`)
    const saved = await prepareContentCommandD1(client, entry.id, {
      patch: { title: 'Current', body: 'Current Block body' },
      expectedUpdatedAt: entry.updatedAt, operationId: 'command:restore:minimal-block:seed',
    }, admin, deps)
    await client.batch(saved.items)
    await client.execute(sql`UPDATE content_entries SET excerpt = 'Dormant excerpt', format = 'dormant' WHERE id = ${entry.id}`)

    const sourceId = saved.result.revisionIds[0]!
    const input = { expectedUpdatedAt: saved.result.entry.updatedAt, operationId: 'command:restore:minimal-block' }
    const prepared = await prepareRestoreContentRevisionD1(client, entry.id, sourceId, input, admin, deps)
    await client.batch(prepared.items)
    expect(prepared.result.entry).toMatchObject({
      title: 'Title', body: 'Body', excerpt: 'Dormant excerpt', format: 'dormant', author: entry.author,
    })
    expect(await client.execute(sql`SELECT excerpt, format FROM content_entries WHERE id = ${entry.id}`))
      .toEqual([{ excerpt: 'Dormant excerpt', format: 'dormant' }])
    const replay = await prepareRestoreContentRevisionD1(client, entry.id, sourceId, input, admin, deps)
    expect(replay.result).toEqual({ ...prepared.result, replayed: true })
    await client.batch(replay.items)
  })

  it('validates, guards, composes and replays an ordinary update through a real D1 batch', async () => {
    const { client, entry } = await fixture()
    const input = { patch: { title: 'Renamed', body: 'Safe <script>removed</script>' }, expectedUpdatedAt: entry.updatedAt, operationId: 'command:update' }
    const prepared = await prepareContentCommandD1(client, entry.id, input, admin, deps)
    expect(prepared.result.entry).toMatchObject({ title: 'Renamed', body: 'Safe ' })
    expect(prepared.result.entry.updatedAt.getTime()).toBeGreaterThan(entry.updatedAt.getTime())
    expect(prepared.result.revisionIds).toHaveLength(1)
    expect(await client.execute(sql`SELECT id FROM content_revisions`)).toEqual([])

    await client.execute(sql`UPDATE content_entries SET author = 'other-author' WHERE id = ${entry.id}`)
    await expect(client.batch(prepared.items)).rejects.toSatisfy(isD1BatchError)
    await client.execute(sql`UPDATE content_entries SET author = ${entry.author} WHERE id = ${entry.id}`)
    const brokenHostGuard = client.prepare(sql`SELECT json_extract('invalid-json', '$')`)
    await expect(client.batch([...prepared.items, brokenHostGuard])).rejects.toSatisfy(isD1BatchError)
    expect(await client.execute(sql`SELECT title FROM content_entries`)).toEqual([{ title: 'Title' }])
    expect(await client.execute(sql`SELECT id FROM content_revisions`)).toEqual([])
    expect(await client.execute(sql`SELECT id FROM delete_outbox`)).toEqual([])
    expect(await client.execute(sql`SELECT id FROM content_lifecycle_journal`)).toEqual([])

    await client.batch(prepared.items)
    expect(await client.execute(sql`SELECT title, body FROM content_entries`)).toEqual([{ title: 'Renamed', body: 'Safe ' }])
    expect(await client.execute(sql`SELECT title FROM content_revisions`)).toEqual([{ title: 'Title' }])
    const replay = await prepareContentCommandD1(client, entry.id, input, admin, deps)
    expect(replay.result.replayed).toBe(true)
    expect(replay.result.revisionIds).toEqual(prepared.result.revisionIds)
    await client.batch(replay.items)
    await expect(prepareContentCommandD1(client, entry.id, { ...input, patch: { title: 'Different' } }, admin, deps))
      .rejects.toMatchObject({ code: 'operation-conflict' })
    await expect(prepareContentCommandD1(client, entry.id, input, { ...admin, capabilities: new Set() }, deps))
      .rejects.toMatchObject({ code: 'access-denied' })
  })

  it('composes editorial dates and transitions with independent versions, then trashes and restores', async () => {
    const { client, entry } = await fixture()
    const dependencies = {
      ...deps,
      rules: [
        { from: 'draft', to: 'published', capability: 'publish' as const },
        { from: 'published', to: 'scheduled', capability: 'publish' as const },
      ],
    }
    const publishedAt = new Date('2026-01-02T03:04:05.000Z')
    await expect(prepareContentCommandD1(client, entry.id, {
      expectedUpdatedAt: entry.updatedAt, operationId: 'date:readonly', date: publishedAt,
    }, admin, dependencies)).rejects.toMatchObject({ code: 'validation', field: 'date' })

    const posted = await prepareContentCommandD1(client, entry.id, {
      operationId: 'command:publish', expectedUpdatedAt: entry.updatedAt,
      transition: { to: 'published', publishedAt },
    }, admin, dependencies)
    await client.batch(posted.items)
    const date = new Date('2026-01-12T03:04:05.000Z')
    const scheduleAt = new Date(Date.now() + 3_600_000)
    const input = { operationId: 'command:sequence', expectedUpdatedAt: posted.result.entry.updatedAt,
      patch: { title: 'Edited' }, date, transition: { to: 'scheduled', scheduleAt } }
    const command = await prepareContentCommandD1(client, entry.id, input, admin, dependencies)
    const projected = client.prepare(sql`SELECT title, status, published_at, updated_at FROM content_entries`)
    const rows = await client.batch([...command.items, projected])
    expect(rows.at(-1)).toEqual([{
      title: 'Edited', status: 'scheduled', published_at: scheduleAt.toISOString(),
      updated_at: command.result.entry.updatedAt.toISOString(),
    }])
    expect(command.result.revisionIds).toHaveLength(3)
    const snapshots = await client.execute<{ snapshot: string }>(sql`SELECT snapshot FROM content_revisions ORDER BY seq`)
    expect(snapshots.slice(-3).map((item) => JSON.parse(item.snapshot))).toMatchObject([
      { title: 'Title', status: 'published', publishedAt: publishedAt.toISOString() },
      { title: 'Edited', status: 'published', publishedAt: publishedAt.toISOString() },
      { title: 'Edited', status: 'published', publishedAt: date.toISOString() },
    ])
    const replay = await prepareContentCommandD1(client, entry.id, input, admin, dependencies)
    expect(replay.result.replayed).toBe(true)
    await client.batch(replay.items)

    const trash = await prepareContentCommandD1(client, entry.id, {
      operationId: 'command:trash', expectedUpdatedAt: command.result.entry.updatedAt, action: 'trash',
    }, admin, dependencies)
    await client.batch(trash.items)
    expect(trash.result.entry).toMatchObject({ status: 'trashed', publishedAt: null })
    const restore = await prepareContentCommandD1(client, entry.id, {
      operationId: 'command:restore', expectedUpdatedAt: trash.result.entry.updatedAt, action: 'restore',
    }, admin, dependencies)
    await client.batch(restore.items)
    expect(restore.result.entry).toMatchObject({ status: 'draft', publishedAt: null, title: 'Edited' })
  })

  it('combines distinct row commands and final projection, rejecting cross-row hierarchy races atomically', async () => {
    const { client, entry } = await fixture()
    const secondId = 'second-command-entry'
    const stamp = entry.updatedAt.toISOString()
    await client.execute(sql`INSERT INTO content_entries
      (id, slug, type, title, body, status, visibility, author, created_at, updated_at, menu_order,
        excerpt, comment_status, ping_status, sticky, last_edited_by, type_definition_revision, status_definition_revision)
      VALUES (${secondId}, 'second', 'book', 'Second', 'Body', 'draft', 'public', ${entry.author}, ${stamp}, ${stamp},
        0, '', 'open', 'open', 0, ${entry.author}, 1, 1)`)
    const first = await prepareContentCommandD1(client, entry.id, {
      operationId: 'batch:cycle:first', expectedUpdatedAt: entry.updatedAt, patch: { parentId: secondId },
    }, admin, deps)
    const second = await prepareContentCommandD1(client, secondId, {
      operationId: 'batch:cycle:second', expectedUpdatedAt: entry.updatedAt, patch: { parentId: entry.id },
    }, admin, deps)
    await expect(client.batch([...first.items, ...second.items])).rejects.toSatisfy(isD1BatchError)
    expect(await client.execute(sql`SELECT parent_id FROM content_entries ORDER BY id`))
      .toEqual([{ parent_id: null }, { parent_id: null }])
    expect(await client.execute(sql`SELECT id FROM content_revisions`)).toEqual([])

    const firstUpdate = await prepareContentCommandD1(client, entry.id, {
      operationId: 'batch:success:first', expectedUpdatedAt: entry.updatedAt, patch: { title: 'First edited' },
    }, admin, deps)
    const secondUpdate = await prepareContentCommandD1(client, secondId, {
      operationId: 'batch:success:second', expectedUpdatedAt: entry.updatedAt, patch: { title: 'Second edited' },
    }, admin, deps)
    const projection = client.prepare(sql`SELECT title FROM content_entries ORDER BY id`)
    const result = await client.batch([...firstUpdate.items, ...secondUpdate.items, projection])
    expect(result.at(-1)).toEqual([{ title: 'First edited' }, { title: 'Second edited' }])
  })
})
