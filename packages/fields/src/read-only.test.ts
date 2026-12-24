import { afterEach, describe, expect, it } from 'vitest'
import { Miniflare } from 'miniflare'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { getTransactionIdentity } from '@openprim/db'
import { createD1Client, type D1Client } from '@openprim/db/sqlite/d1'
import {
  DEFAULT_BLOCK_POLICY, EMPTY_BLOCK_DOCUMENT_VERSION, getBlockDocument, prepareSetBlockDocumentD1, resolveFieldBlocks, setBlockDocument, validateBlockDocument,
  type BlockDocument, type BlockNode, type CodeFieldBlock,
} from './blocks.js'
import { fieldsRequestHash } from './definition-lifecycle.js'
import { fieldsMigrationSql, fieldsRecursiveEavForwardMigrationSql } from './migrate.js'
import { createOptionsPage, getOptionsValues, setOptionsValues } from './options.js'
import { makePgHarness } from './pg-harness.js'
import { changedReadOnly } from './read-only.js'
import { captureFieldsRevision, fieldsRuntimeMigrationSql, prepareCaptureFieldsRevisionD1, prepareRestoreFieldsRevisionD1, restoreFieldsRevision } from './revisions.js'
import { canonicalFieldGroupHash, parseFieldGroupDefinition, type AnyFieldDefinition, type FieldGroup } from './schema.js'
import type { FieldsContext } from './types.js'
import { decodeFieldValueNodes, encodeFieldValueNodes, type FieldValueMap } from './values.js'

const field = (key: string, type: string, more: object = {}) => ({ key, name: key, label: key, type, settings: {}, ...more })
const locked = { readOnly: true }
const dates = { settings: { inputFormat: 'Y-m-d', displayFormat: 'Y-m-d', returnFormat: 'Y-m-d' } }
const group = (key: string, fields: object[]): FieldGroup => parseFieldGroupDefinition({
  key, title: key, active: true, location: [[{ parameter: 'optionsPage', operator: 'eq', value: 'site' }]], fields,
})
const fieldsOf = (readOnly: object) => [
  field('title', 'text'),
  field('score', 'number', readOnly),
  field('since', 'date', { ...dates, ...readOnly }),
  field('note', 'richText', readOnly),
  field('rows', 'repeater', { settings: { fields: [field('name', 'text'), field('price', 'number', { ...readOnly, defaultValue: 10 })] } }),
]
/** In the first version, everybody could change all of the fields. */
const before = group('page', fieldsOf({}))
const today = group('page', [...fieldsOf(locked), field('status', 'text', { ...locked, defaultValue: 'draft' })])
const values = { title: 'Hello', score: 7.5, since: '2026-08-22', note: '<p>Hi</p>', rows: [{ rowId: 'a', values: { name: 'One', price: 3 } }] }
const without = (key: keyof typeof values) => Object.fromEntries(Object.entries(values).filter(([name]) => name !== key))

const ref = { entityType: 'content', entityId: 'entry-1' }
const blocks: CodeFieldBlock[] = ['hero', 'card'].map((key) => ({ key, title: key, fieldGroupKeys: ['page'], origin: 'code' }))
const someone = (principal: { capabilities?: string[]; system?: boolean } = {}): FieldsContext => ({
  principal: { id: 'someone', system: principal.system, capabilities: new Set(['options.read', 'options.write', 'options.manage', ...principal.capabilities ?? []]) },
  authorization: { assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'policy-1' }) },
  sanitizer: { sanitizeHtml: (html) => html },
})
const editor = someone(), system = someone({ system: true }), trusted = someone({ capabilities: ['fields.editReadOnly'] })
const isReadOnly = (at: string) => ({ name: 'FieldValidationError', field: at, detail: 'is read-only' })

let teardown: (() => Promise<void>) | undefined
afterEach(async () => { await teardown?.(); teardown = undefined })

type Db = { execute(query: SQLWrapper): Promise<unknown> }
type Mutation = { expectedVersion: string; operationId: string; parentRevisionId: string }
const mutation = (expectedVersion: string): Mutation => ({ expectedVersion, operationId: crypto.randomUUID(), parentRevisionId: 'parent' })

async function addDefinitions(db: Db) {
  const now = '2026-08-22T00:00:00.000Z'
  for (const [index, definition] of [before, today].entries()) {
    await db.execute(sql`INSERT INTO field_definition_versions (group_key, revision, canonical_hash, definition, origin, created_at)
      VALUES (${definition.key}, ${index + 1}, ${await canonicalFieldGroupHash(definition)}, ${JSON.stringify(definition)}, 'db', ${now})`)
  }
  await db.execute(sql`INSERT INTO field_group_definitions (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
    VALUES (${today.key}, 'db', 2, true, 2, ${await canonicalFieldGroupHash(today)}, ${JSON.stringify(today)}, ${now}, ${now})`)
}

async function postgres() {
  const harness = await makePgHarness(), { db } = harness
  teardown = harness.teardown
  for (const statement of fieldsMigrationSql().split(';').map((item) => item.trim()).filter(Boolean)) await db.execute(sql.raw(statement))
  for (const statement of [...fieldsRecursiveEavForwardMigrationSql('postgres'), ...fieldsRuntimeMigrationSql('postgres')]) await db.execute(sql.raw(statement))
  await addDefinitions(db)
  return {
    db,
    capture: (input: Mutation, context: FieldsContext) => db.transaction((tx) => captureFieldsRevision(tx, ref, { ...input, expectedTransactionIdentity: getTransactionIdentity(tx) }, context)),
    restore: (id: string, input: Mutation, context: FieldsContext) => db.transaction((tx) => restoreFieldsRevision(tx, ref, id, { ...input, expectedTransactionIdentity: getTransactionIdentity(tx) }, context)),
    async setBlocks(document: BlockDocument, input: Mutation, context: FieldsContext) {
      const registry = await resolveFieldBlocks(db, { codeBlocks: blocks })
      const validated = await validateBlockDocument(document, registry, { resolve: async () => null }, context, DEFAULT_BLOCK_POLICY)
      return db.transaction((tx) => setBlockDocument(tx, ref, validated, { ...input, expectedTransactionIdentity: getTransactionIdentity(tx) }, registry, context))
    },
  }
}

async function d1(): Promise<Omit<Awaited<ReturnType<typeof postgres>>, 'db'> & { db: D1Client }> {
  const runtime = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response(null) } }', d1Databases: ['DB'] })
  teardown = () => runtime.dispose()
  const db = createD1Client(await runtime.getD1Database('DB'))
  await db.execute(sql`CREATE TABLE field_values (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
    group_id TEXT NOT NULL, field_key TEXT NOT NULL, ordinal INTEGER NOT NULL, value_text TEXT, value_num REAL,
    value_bool INTEGER, value_date TEXT, ref_type TEXT, ref_id TEXT, ref_meta TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`)
  await db.execute(sql`CREATE TABLE field_groups (id TEXT PRIMARY KEY, key TEXT NOT NULL, definition TEXT, created_at TEXT, updated_at TEXT)`)
  for (const statement of [...fieldsRecursiveEavForwardMigrationSql('d1'), ...fieldsRuntimeMigrationSql('d1')]) await db.execute(sql.raw(statement))
  await addDefinitions(db)
  const prepareEvidence = (client: Pick<D1Client, 'prepare'>) => [client.prepare(sql`SELECT 1 AS ok`)]
  const commit = async <T>({ items, result }: { items: Parameters<D1Client['batch']>[0]; result: T }) => { await db.batch(items); return result }
  return {
    db,
    capture: async (input, context) => commit(await prepareCaptureFieldsRevisionD1(db, ref, input, context)),
    restore: async (id, input, context) => commit(await prepareRestoreFieldsRevisionD1(db, ref, id, { ...input, prepareEvidence }, context)),
    async setBlocks(document, input, context) {
      const registry = await resolveFieldBlocks(db, { codeBlocks: blocks })
      const validated = await validateBlockDocument(document, registry, { resolve: async () => null }, context, DEFAULT_BLOCK_POLICY)
      return commit(await prepareSetBlockDocumentD1(db, ref, validated, { ...input, prepareEvidence }, registry, context))
    },
  }
}

/** Puts values there as an import does, and gives the version of the record. */
async function store(db: Db, next: FieldValueMap | null, revision = 2): Promise<string> {
  await db.execute(sql`DELETE FROM field_value_nodes`)
  const ids = new Map<string, string>(), definition = revision === 1 ? before : today
  const rows = next ? encodeFieldValueNodes(definition, next, {
    ...ref, definitionRevision: revision, nodeIdForPath: (path) => ids.get(path) ?? (ids.set(path, crypto.randomUUID()), ids.get(path)!),
  }) : []
  for (const row of rows) {
    await db.execute(sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision, field_key, path, parent_node_id, row_id, layout_key,
      node_kind, ordinal, is_null, value_text, value_number, value_boolean, value_date_time, value_ref, value_json, created_at, updated_at)
      VALUES (${row.nodeId}, ${row.entityType}, ${row.entityId}, ${row.groupKey}, ${row.definitionRevision}, ${row.fieldKey}, ${row.path}, ${row.parentNodeId}, ${row.rowId}, ${row.layoutKey},
      ${row.nodeKind}, ${row.ordinal}, ${sql.raw(String(row.isNull))}, ${row.valueText}, ${row.valueNumber}, NULL, NULL, NULL, ${row.valueJson}, '2026-08-22T00:00:00.000Z', '2026-08-22T00:00:00.000Z')`)
  }
  const read = next ? { page: decodeFieldValueNodes(definition, rows, { definitionRevision: revision }) } : {}
  return fieldsRequestHash({ definitionVersions: next ? { page: revision } : {}, values: read, blockDocument: (await getBlockDocument(db, ref, system))?.document ?? null })
}
const storedValue = async (db: Db, path: string) => {
  const result = await db.execute(sql`SELECT value_text, value_number FROM field_value_nodes WHERE path = ${path}`)
  const [row] = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as { value_text: string | null; value_number: unknown }[]
  return row && (row.value_text ?? Number(row.value_number))
}

const block = (page: FieldValueMap, { id = 'one', type = 'hero', revision = 2 } = {}): BlockNode =>
  ({ kind: 'inline', id, type, blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'page', definitionRevision: revision, values: page }] })
const page = (...roots: BlockNode[]): BlockDocument => ({ version: 1, roots })

describe.each([['Postgres', postgres], ['D1', d1]] as const)('read-only fields on %s', (_name, start) => {
  it('stay as they are in a stored block', async () => {
    const { setBlocks } = await start()
    let { version } = await setBlocks(page(block(values)), mutation(EMPTY_BLOCK_DOCUMENT_VERSION), system)
    const save = async (next: BlockNode, context = editor) => { ({ version } = await setBlocks(page(next), mutation(version), context)) }

    await save(block(values))
    await save(block({ ...values, title: 'Bye' }))
    await save(block(values, { revision: 1 }))
    await save(block(values))
    const at = 'roots.0.fieldGroups.page'
    await expect(save(block({ ...values, score: 8 }))).rejects.toMatchObject(isReadOnly(`${at}.score`))
    await expect(save(block({ ...values, score: 8 }, { revision: 1 }))).rejects.toMatchObject(isReadOnly(`${at}.score`))
    await expect(save(block({ ...values, since: '2026-08-23' }))).rejects.toMatchObject(isReadOnly(`${at}.since`))
    await expect(save(block(without('note')))).rejects.toMatchObject(isReadOnly(`${at}.note`))
    await expect(save(block({ ...values, status: 'live' }))).rejects.toMatchObject(isReadOnly(`${at}.status`))
    await expect(save(block({ ...values, rows: [{ rowId: 'a', values: { name: 'One', price: 4 } }] }))).rejects.toMatchObject(isReadOnly(`${at}.rows.0.price`))

    await save(block({ ...values, score: 8 }), trusted)
    await save(block({ ...values, score: 9 }), system)
    await expect(save(block(values))).rejects.toMatchObject(isReadOnly(`${at}.score`))
  }, 60_000)

  it('start with their default in a new block or row', async () => {
    const { setBlocks } = await start()
    const first = await setBlocks(page(block({ title: 'New', status: 'draft' })), mutation(EMPTY_BLOCK_DOCUMENT_VERSION), editor)
    const rows = (price?: number) => [{ rowId: 'b', values: { name: 'Two', ...(price === undefined ? {} : { price }) } }]
    const save = (...roots: BlockNode[]) => setBlocks(page(...roots), mutation(first.version), editor)
    const stays = { title: 'New', status: 'draft' }
    await expect(save(block(stays), block({ score: 1 }, { id: 'two' }))).rejects.toMatchObject(isReadOnly('roots.1.fieldGroups.page.score'))
    await expect(save(block({ status: 'live' }, { type: 'card' }))).rejects.toMatchObject(isReadOnly('roots.0.fieldGroups.page.status'))
    await expect(save(block({ ...stays, rows: rows(11) }))).rejects.toMatchObject(isReadOnly('roots.0.fieldGroups.page.rows.0.price'))
    const second = await save(block({ title: 'No status' }, { id: 'two' }), block({ ...stays, rows: rows(10) }))
    const third = await setBlocks(page(block({ ...stays, rows: [...rows(10), { rowId: 'c', values: { name: 'Three' } }] })), mutation(second.version), editor)
    await setBlocks(page(), mutation(third.version), editor)
  }, 60_000)

  it('refuse a version that had other values', async () => {
    const { db, capture, restore } = await start()
    const { id } = await capture(mutation(await store(db, values)), editor)
    await restore(id, mutation(await store(db, { ...values, title: 'Bye' })), editor)
    expect(await storedValue(db, '/f:title')).toBe('Hello')

    await expect(restore(id, mutation(await store(db, { ...values, score: 8 })), editor)).rejects.toMatchObject(isReadOnly('page.score'))
    expect(await storedValue(db, '/f:score')).toBe(8)
    await expect(restore(id, mutation(await store(db, { ...values, status: 'live' })), editor)).rejects.toMatchObject(isReadOnly('page.status'))
    await expect(restore(id, mutation(await store(db, null)), editor)).rejects.toMatchObject(isReadOnly('page.score'))
    await restore(id, mutation(await store(db, { ...values, score: 8 })), trusted)
    expect(await storedValue(db, '/f:score')).toBe(7.5)
    await restore(id, mutation(await store(db, { ...values, score: 8 })), system)
  }, 60_000)

  it('refuse a version from before they were read-only, and one from before they were there', async () => {
    const { db, capture, restore } = await start()
    const old = await capture(mutation(await store(db, values, 1)), editor), empty = await capture(mutation(await store(db, null)), editor)
    await restore(old.id, mutation(await store(db, { ...values, title: 'Bye' })), editor)
    await expect(restore(old.id, mutation(await store(db, { ...values, score: 8 })), editor)).rejects.toMatchObject(isReadOnly('page.score'))
    await expect(restore(empty.id, mutation(await store(db, values)), editor)).rejects.toMatchObject(isReadOnly('page.score'))
    await restore(empty.id, mutation(await store(db, { title: 'Only this', rows: [] })), editor)
    expect(await storedValue(db, '/f:title')).toBeUndefined()
  }, 60_000)

  it('refuse a version with other values in a block', async () => {
    const { db, capture, restore, setBlocks } = await start()
    const first = await setBlocks(page(block(values)), mutation(EMPTY_BLOCK_DOCUMENT_VERSION), system)
    const { id } = await capture(mutation(await store(db, null)), editor)
    const second = await setBlocks(page(block({ ...values, title: 'Bye' })), mutation(first.version), editor)
    await restore(id, mutation(await store(db, null)), editor)
    const current = await getBlockDocument(db, ref, editor)
    expect(current?.document).toEqual(page(block(values)))
    expect(current?.version).not.toBe(second.version)

    await setBlocks(page(block({ ...values, score: 8 })), mutation(current!.version), system)
    await expect(restore(id, mutation(await store(db, null)), editor)).rejects.toMatchObject(isReadOnly('roots.0.fieldGroups.page.score'))
    await restore(id, mutation(await store(db, null)), trusted)
  }, 60_000)
})

describe('read-only fields', () => {
  it('stay as they are on an options page', async () => {
    const { db } = await postgres()
    const definition = { key: 'site', title: 'Site', readCapability: 'options.read', writeCapability: 'options.write', manageCapability: 'options.manage', position: 1 }
    await db.transaction((tx) => createOptionsPage(tx, definition, system, { operationId: 'create' }))
    const save = async (next: FieldValueMap, context = editor) => {
      const { version } = await getOptionsValues(db, 'site', context)
      return db.transaction((tx) => setOptionsValues(tx, 'site', { page: next }, { expectedVersion: version, operationId: crypto.randomUUID() }, context))
    }
    await expect(save(values)).rejects.toMatchObject(isReadOnly('page.score'))
    await save({ title: 'First' })
    await save(values, system)
    const { page: read } = (await getOptionsValues(db, 'site', editor)).values
    await save(Object.fromEntries(Object.entries(read!).filter(([, value]) => value !== null)))
    await save({ ...values, title: 'Bye' })
    await expect(save({ ...values, score: 8 })).rejects.toMatchObject(isReadOnly('page.score'))
    await expect(save({ title: 'Only this' })).rejects.toMatchObject(isReadOnly('page.score'))
    await expect(save({ ...values, rows: [{ rowId: 'a', values: { name: 'One' } }] })).rejects.toMatchObject(isReadOnly('page.rows.0.price'))
    expect((await getOptionsValues(db, 'site', editor)).values.page).toMatchObject({ ...values, title: 'Bye' })
    await save({ ...values, score: 8 }, trusted)
    expect((await getOptionsValues(db, 'site', editor)).values.page).toMatchObject({ score: 8 })
  }, 60_000)

  it('are found in groups, layouts and clones', async () => {
    const [price] = group('x', [field('price', 'number', locked)]).fields as [AnyFieldDefinition]
    const { fields } = group('x', [
      field('box', 'group', { settings: { fields: [price] } }),
      field('parts', 'flexible', { settings: { layouts: [{ key: 'offer', name: 'offer', label: 'Offer', fields: [price] }] } }),
      field('copy', 'clone', { settings: { sourceGroupKeys: ['x'] } }),
    ])
    const clones = { resolve: () => [price] }, was = { box: { price: 1 }, parts: [{ rowId: 'a', layoutKey: 'offer', values: { price: 1 } }], copy: { price: 1 } }
    const change = (next: FieldValueMap, resolver: typeof clones | undefined = clones) => changedReadOnly(fields, was, { ...was, ...next }, 'x', resolver)
    expect(await change({})).toBeNull()
    expect(await change({ box: { price: 2 } })).toBe('x.box.price')
    expect(await change({ parts: [{ rowId: 'a', layoutKey: 'offer', values: { price: 2 } }] })).toBe('x.parts.0.price')
    expect(await change({ copy: { price: 2 } })).toBe('x.copy.price')
    const withoutResolver = (next: FieldValueMap) => changedReadOnly(fields, was, { ...was, ...next }, 'x', undefined)
    expect(await withoutResolver({})).toBeNull()
    await expect(withoutResolver({ copy: { price: 2 } })).rejects.toMatchObject({ code: 'capability-unavailable', field: 'x.copy' })
  })
})
