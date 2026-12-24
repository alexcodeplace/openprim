import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { bothDatabases } from './d1-harness.js'
import { isFieldValuesChangedError } from './errors.js'
import { registerFieldGroups } from './groups.js'
import { pushSchema } from './migrate.js'
import { makePgHarness } from './pg-harness.js'
import type { FieldsChange } from './record-change.js'
import { recordOptions, saveBlocks } from './record-options.js'
import { getValues } from './record-values.js'
import { canonicalFieldGroupHash, type FieldGroup } from './schema.js'
import { fieldsRecursiveEavForwardMigrationSql } from './migrations/recursive-eav.js'
import { captureFieldsRevision, fieldsRuntimeMigrationSql, restoreFieldsRevision } from './revisions.js'
import {
  DEFAULT_BLOCK_POLICY,
  EMPTY_BLOCK_DOCUMENT_VERSION,
  applyFieldBlockChange,
  createFieldBlock,
  deleteBlockDocument,
  getBlockDocument,
  defineFieldBlock,
  previewFieldBlockChange,
  resolveFieldBlocks,
  setBlockDocument,
  validateBlockDocument,
  type BlockDocument,
  type FieldBlockDefinition,
  type InlineBlockNode,
  type ReusableBlockResolver,
} from './blocks.js'
import type { FieldsAuthorization, FieldsContext } from './types.js'
import { system, type Actor } from '@openprim/util/actor'
import { fieldsRequestHash } from './definition-lifecycle.js'

const group: FieldGroup = Object.freeze({
  key: 'block_fields',
  title: 'Block Fields',
  active: true,
  location: Object.freeze([Object.freeze([{ parameter: 'surface', operator: 'eq' as const, value: 'block' }])]),
  fields: Object.freeze([
    Object.freeze({ key: 'heading', name: 'heading', label: 'Heading', type: 'text', required: true, settings: Object.freeze({ maxLength: 100 }) }),
  ]),
})
const hero: FieldBlockDefinition = Object.freeze({ key: 'hero', title: 'Hero', fieldGroupKeys: Object.freeze(['block_fields']) })
const card: FieldBlockDefinition = Object.freeze({ key: 'card', title: 'Card', fieldGroupKeys: Object.freeze(['block_fields']) })
const ref = Object.freeze({ entityType: 'content', entityId: 'entry-1' })
const entry = { type: 'content', id: 'entry-1' }
const noReusable: ReusableBlockResolver = Object.freeze({ resolve: async () => null })

let teardown: (() => Promise<void>) | undefined
afterEach(async () => { await teardown?.(); teardown = undefined })

function context(): FieldsContext {
  const actor: Actor = Object.freeze({ userId: 'editor-1', capabilities: ['fields.manage'] })
  const authorization: FieldsAuthorization = Object.freeze({ assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'policy-1' }) })
  return Object.freeze({ actor, authorization })
}
const person = () => {
  const { actor, authorization } = context()
  return { actor: actor!, options: { authorization: authorization as FieldsAuthorization } }
}
async function fixture(definition = group) {
  const harness = await makePgHarness(); teardown = harness.teardown
  for (const statement of fieldsRecursiveEavForwardMigrationSql('postgres')) await harness.db.execute(sql.raw(statement))
  for (const statement of fieldsRuntimeMigrationSql('postgres')) await harness.db.execute(sql.raw(statement))
  const hash = await canonicalFieldGroupHash(definition), now = new Date('2026-08-22T00:00:00.000Z').toISOString()
  await harness.db.execute(sql`INSERT INTO field_group_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES (${definition.key},'db',1,true,1,${hash},${JSON.stringify(definition)},${now},${now})`)
  await harness.db.execute(sql`INSERT INTO field_definition_versions (group_key,revision,canonical_hash,definition,origin,created_at) VALUES (${definition.key},1,${hash},${JSON.stringify(definition)},'db',${now})`)
  return harness
}
function heroDocument(type = 'hero'): BlockDocument {
  return Object.freeze({ version: 1, roots: Object.freeze([Object.freeze({
    kind: 'inline' as const,
    id: 'node-1',
    type,
    blockDefinitionRevision: 1,
    fieldGroups: Object.freeze([Object.freeze({ groupKey: 'block_fields', definitionRevision: 1, values: Object.freeze({ heading: 'Hello' }) })]),
  })]) })
}
describe.each(await bothDatabases())('the blocks of a record on %s', (_name, { db, teardown: stop }) => {
  afterAll(() => stop())

  it('saves and removes blocks in blocks, once, and stops the second of two people', async () => {
    const { actor, options } = person(), seen: string[] = []
    const heard = { ...options, onChange: ({ action, id }: FieldsChange) => { seen.push(`${action} ${id}`); return [] } }
    await pushSchema(db)
    await registerFieldGroups(db, [group])
    const registry = await resolveFieldBlocks(db, { codeBlocks: [defineFieldBlock({ ...hero, supports: { innerBlocks: true } }), defineFieldBlock(card)] })
    const [outside] = heroDocument().roots, [inside] = heroDocument('card').roots
    const document: BlockDocument = { version: 1, roots: [{ ...outside as InlineBlockNode, children: [{ ...inside as InlineBlockNode, id: 'node-2' }] }] }
    const validated = await validateBlockDocument(document, registry, noReusable, context(), DEFAULT_BLOCK_POLICY)
    const command = { ref: entry, document: validated, registry, expectedVersion: EMPTY_BLOCK_DOCUMENT_VERSION, operationId: 'set-1', parentRevisionId: 'revision-1' }
    await expect(setBlockDocument(db, actor, command, { ...options, onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] })).rejects.toThrow()
    expect(await getBlockDocument(db, actor, { ref: entry }, options)).toBeNull()

    const saved = await setBlockDocument(db, actor, command, heard)
    expect(await setBlockDocument(db, actor, command, heard)).toEqual(saved)
    expect(await getBlockDocument(db, actor, { ref: entry }, options)).toEqual(saved)
    expect(saved.document).toEqual(document)
    await expect(setBlockDocument(db, actor, { ...command, operationId: 'set-2' }, heard)).rejects.toMatchObject({ code: 'stale-version' })
    await expect(getBlockDocument(db, actor, { ref: entry }, { authorization: { ...options.authorization, assert: () => { throw new Error('no') } } })).rejects.toMatchObject({ code: 'access-denied' })

    await db.execute(sql`UPDATE field_block_documents SET host_session_id = 'import-1'`)
    expect(await getBlockDocument(db, actor, { ref: entry }, options)).toBeNull()
    await expect(setBlockDocument(db, actor, { ...command, expectedVersion: saved.version, operationId: 'set-3' }, heard)).rejects.toSatisfy(isFieldValuesChangedError)
    await db.execute(sql`UPDATE field_block_documents SET host_session_id = NULL`)

    const removal = { ref: entry, expectedVersion: saved.version, operationId: 'remove-1', parentRevisionId: 'revision-1' }
    await deleteBlockDocument(db, actor, removal, heard)
    await deleteBlockDocument(db, actor, removal, heard)
    expect(await getBlockDocument(db, actor, { ref: entry }, options)).toBeNull()
    expect(seen).toEqual(['blocks.saved entry-1', 'blocks.removed entry-1'])
  })

  it('asks for required fields of blocks that are new or changed, and leaves the others alone', async () => {
    const writer = { userId: 'writer', capabilities: ['fields.edit'] }, ref = { type: 'content', id: 'entry-2' }
    const settings = { codeBlocks: [defineFieldBlock({ ...hero, supports: { innerBlocks: true } }), defineFieldBlock(card)] }
    const block = (id: string, heading: string, more: object = {}): InlineBlockNode =>
      ({ ...heroDocument().roots[0] as InlineBlockNode, id, fieldGroups: [{ groupKey: 'block_fields', definitionRevision: 1, values: { heading } }], ...more })
    const save = (version: string, ...roots: InlineBlockNode[]) => saveBlocks(db, writer, { ref, document: { version: 1, roots }, version, parentRevisionId: 'r' }, settings)
    const refused = (field: string) => ({ code: 'validation', field, detail: expect.stringContaining('heading of the block hero') })
    await expect(save(EMPTY_BLOCK_DOCUMENT_VERSION, block('a', ''))).rejects.toMatchObject(refused('roots.0.fieldGroups.block_fields.heading'))

    // Stored without this check, as by an import.
    const { options } = person(), registry = await resolveFieldBlocks(db, settings)
    const document = await validateBlockDocument({ version: 1, roots: [block('a', '')] }, registry, noReusable, context(), DEFAULT_BLOCK_POLICY)
    const stored = await setBlockDocument(db, writer, { ref, document, registry, expectedVersion: EMPTY_BLOCK_DOCUMENT_VERSION, operationId: 'stored', parentRevisionId: 'r' }, options)
    const more = await save(stored.version, block('b', 'New'), block('a', '', { children: [block('c', 'Inside')] }))
    expect(more.document.roots.map(({ id }) => id)).toEqual(['b', 'a'])
    await expect(save(more.version, block('a', '', { children: [block('c', '')] }))).rejects.toMatchObject(refused('roots.0.children.0.fieldGroups.block_fields.heading'))
    await expect(save(more.version, block('b', ''), block('a', ''))).rejects.toMatchObject(refused('roots.0.fieldGroups.block_fields.heading'))
    expect((await save(more.version, block('a', 'Now'))).document.roots).toHaveLength(1)
  })

  it('has an old and a new version of a block on one page, and changes a read-only field only for your own code', async () => {
    const writer = { userId: 'writer', capabilities: ['fields.edit'] }, ref = { type: 'content', id: 'entry-3' }, now = new Date().toISOString()
    const prices = (readOnly: boolean): FieldGroup => {
      const price = { key: 'price', name: 'price', label: 'Price', type: 'number', defaultValue: 10, ...(readOnly ? { readOnly } : {}), settings: {} } as const
      const note = { key: 'note', name: 'note', label: 'Note', type: 'text', settings: {} } as const
      return { ...group, key: 'block_prices', title: 'Prices', fields: [price, note, { key: 'rows', name: 'rows', label: 'Rows', type: 'repeater', settings: { fields: [price, note] } }] }
    }
    const offer = (id: string, revision: number, values: object, ...children: InlineBlockNode[]): InlineBlockNode =>
      ({ kind: 'inline', id, type: 'offer', blockDefinitionRevision: revision, fieldGroups: [{ groupKey: 'block_prices', definitionRevision: revision, values: { ...values } }], children })
    const save = (version: string, roots: InlineBlockNode[], actor: Actor = writer) => saveBlocks(db, actor, { ref, document: { version: 1, roots }, version, parentRevisionId: 'r' })
    const refused = (field: string) => ({ field, detail: 'is read-only' })

    await registerFieldGroups(db, [prices(false)])
    for (const [revision, title] of [[1, 'Offer'], [2, 'New offer']] as const) {
      const definition = { key: 'offer', title, fieldGroupKeys: ['block_prices'], supports: { innerBlocks: true } }, hash = await fieldsRequestHash(definition)
      await db.execute(sql`INSERT INTO field_block_definition_versions (block_key, revision, canonical_hash, definition, origin, created_at)
        VALUES ('offer', ${revision}, ${hash}, ${JSON.stringify(definition)}, 'db', ${now})`)
      if (revision === 2) await db.execute(sql`INSERT INTO field_block_definitions (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
        VALUES ('offer', 'db', 2, true, 2, ${hash}, ${JSON.stringify(definition)}, ${now}, ${now})`)
    }
    const old = offer('a', 1, { price: 5, rows: [{ rowId: 'x', values: { price: 5 } }] }), first = await save(EMPTY_BLOCK_DOCUMENT_VERSION, [old])
    await registerFieldGroups(db, [prices(true)])

    const added = offer('b', 2, { price: 10, note: 'New' }), page = await save(first.version, [old, added])
    expect(page).toMatchObject({ document: { roots: [old, added] }, definitionVersions: { 'block:offer': 2, 'group:block_prices': 2 } })
    const at = 'fieldGroups.block_prices'
    await expect(save(page.version, [offer('a', 1, { price: 6 }), added])).rejects.toMatchObject(refused(`roots.0.${at}.price`))
    await expect(save(page.version, [offer('a', 1, { note: 'No price' }), added])).rejects.toMatchObject(refused(`roots.0.${at}.price`))
    await expect(save(page.version, [offer('a', 1, { price: 5, rows: [{ rowId: 'x', values: { price: 6 } }] }), added])).rejects.toMatchObject(refused(`roots.0.${at}.rows.0.price`))
    await expect(save(page.version, [old, offer('b', 1, { price: 11 })])).rejects.toMatchObject(refused(`roots.1.${at}.price`))
    await expect(save(page.version, [old, offer('b', 2, { price: 10 }, offer('c', 2, { price: 99 }))])).rejects.toMatchObject(refused(`roots.1.children.0.${at}.price`))

    const changed = await save(page.version, [offer('b', 2, { price: 10, note: 'Moved' }, offer('c', 2, {})), offer('a', 2, { price: 5, note: 'Up to date' })])
    expect((await save(changed.version, [offer('a', 2, { price: 6 })], system)).document.roots).toMatchObject([{ id: 'a', fieldGroups: [{ values: { price: 6 } }] }])
  })

  it('goes back to blocks with the read-only values of today, or with their defaults when a block or row is gone', async () => {
    const writer = { userId: 'writer', capabilities: ['fields.edit'] }, ref = { type: 'content', id: 'entry-4' }
    const rating = { key: 'rating', name: 'rating', label: 'Rating', type: 'number', readOnly: true, defaultValue: 3, settings: {} } as const
    const note = { key: 'note', name: 'note', label: 'Note', type: 'text', settings: {} } as const
    await registerFieldGroups(db, [{ ...group, key: 'block_reviews', title: 'Reviews', fields: [rating, note, { key: 'rows', name: 'rows', label: 'Rows', type: 'repeater', settings: { fields: [rating, note] } }] }])
    const codeBlocks = [defineFieldBlock({ key: 'review', title: 'Review', fieldGroupKeys: ['block_reviews'], supports: { innerBlocks: true } })]
    const review = (id: string, values: object, ...children: InlineBlockNode[]): InlineBlockNode =>
      ({ kind: 'inline', id, type: 'review', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'block_reviews', definitionRevision: 1, values: { ...values } }], children })
    const row = (rowId: string, rating: number) => ({ rowId, values: { rating } })
    const next = async () => ({ ref, expectedVersion: (await getValues(db, ref)).version, operationId: crypto.randomUUID(), parentRevisionId: 'r' })
    const page = async () => (await getBlockDocument(db, writer, { ref }, recordOptions()))!.document.roots
    const save = (version: string, roots: InlineBlockNode[]) => saveBlocks(db, system, { ref, document: { version: 1, roots }, version, parentRevisionId: 'r' }, { codeBlocks })

    const before = [review('a', { rating: 5, note: 'Old', rows: [row('x', 5), row('y', 4)] }, review('b', { rating: 5 })), review('c', { rating: 5, note: 'Back' })]
    const first = await save(EMPTY_BLOCK_DOCUMENT_VERSION, before)
    const { id: revisionId } = await captureFieldsRevision(db, writer, await next(), recordOptions())
    await save(first.version, [review('b', { rating: 6 }), review('a', { rating: 8, note: 'New', rows: [row('x', 9)] })])

    const command = { ...await next(), revisionId }, restored = await restoreFieldsRevision(db, writer, command, recordOptions()), at = 'fieldGroups.block_reviews'
    expect(restored.kept).toEqual([`roots.0.${at}.rating`, `roots.0.${at}.rows.0.rating`, `roots.0.${at}.rows.1.rating`, `roots.0.children.0.${at}.rating`, `roots.1.${at}.rating`])
    expect(await page()).toEqual([review('a', { rating: 8, note: 'Old', rows: [row('x', 9), row('y', 3)] }, review('b', { rating: 6 })), review('c', { rating: 3, note: 'Back' })])
    expect(await restoreFieldsRevision(db, writer, command, recordOptions())).toEqual(restored)

    expect(await restoreFieldsRevision(db, system, { ...await next(), revisionId }, recordOptions())).toMatchObject({ kept: [] })
    expect(await page()).toEqual(before)

    // Another type with the same id is a new block.
    const other = defineFieldBlock({ key: 'comment', title: 'Comment', fieldGroupKeys: ['block_reviews'] }), { version } = (await getBlockDocument(db, writer, { ref }, recordOptions()))!
    const swap = (rating: number) => saveBlocks(db, writer, { ref, document: { version: 1, roots: [{ ...review('c', { rating }), type: 'comment' }] }, version, parentRevisionId: 'r' }, { codeBlocks: [...codeBlocks, other] })
    await expect(swap(5)).rejects.toMatchObject({ field: `roots.0.${at}.rating`, detail: 'is read-only' })
    expect((await swap(3)).document.roots).toMatchObject([{ id: 'c', type: 'comment' }])
  })

  it('can be saved when a block came back without a required read-only field, and takes a page that is larger than 1 MB', async () => {
    const writer = { userId: 'writer', capabilities: ['fields.edit'] }, ref = { type: 'content', id: 'entry-7' }
    const code = { key: 'code', name: 'code', label: 'Code', type: 'text', required: true, settings: {} } as const
    const note = { key: 'note', name: 'note', label: 'Note', type: 'text', settings: {} } as const
    const badges = (first: object) => registerFieldGroups(db, [{ ...group, key: 'block_badges', title: 'Badges', fields: [first as typeof code, note] }])
    await badges(code)
    const codeBlocks = [defineFieldBlock({ key: 'badge', title: 'Badge', fieldGroupKeys: ['block_badges'] })], blockPolicy = { ...DEFAULT_BLOCK_POLICY, maxBytes: 1_900_000 }
    const badge = (id: string, values: object): InlineBlockNode => ({ kind: 'inline', id, type: 'badge', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'block_badges', definitionRevision: 1, values: { ...values } }] })
    const save = async (actor: Actor, ...roots: InlineBlockNode[]) => {
      const version = (await getBlockDocument(db, writer, { ref }, recordOptions()))?.version ?? EMPTY_BLOCK_DOCUMENT_VERSION
      return (await saveBlocks(db, actor, { ref, document: { version: 1, roots }, version, parentRevisionId: 'r' }, { codeBlocks, blockPolicy })).document.roots
    }
    const next = async () => ({ ref, expectedVersion: (await getValues(db, ref)).version, operationId: crypto.randomUUID(), parentRevisionId: 'r' })
    await save(system, badge('a', { code: 'A1', note: 'One' }))
    const { id: revisionId } = await captureFieldsRevision(db, writer, await next(), recordOptions())
    await save(system)
    await badges({ ...code, readOnly: true })
    await restoreFieldsRevision(db, writer, { ...await next(), revisionId }, recordOptions())
    expect(await save(writer, badge('a', { note: 'Two' }))).toEqual([badge('a', { note: 'Two' })])
    await expect(save(writer, badge('a', { note: 'Two' }), badge('b', { note: 'New' }))).rejects.toMatchObject({ field: 'roots.1.fieldGroups.block_badges.code' })

    // `setBlockDocument` asks for it as well, also when the block has another id now or the value is left out.
    const set = async (actor: Actor, ...roots: InlineBlockNode[]) => {
      const registry = await resolveFieldBlocks(db, { codeBlocks }), expectedVersion = (await getBlockDocument(db, writer, { ref }, recordOptions()))!.version
      const document = await validateBlockDocument({ version: 1, roots }, registry, noReusable, { ...recordOptions(), actor }, blockPolicy)
      return (await setBlockDocument(db, actor, { ref, document, registry, expectedVersion, operationId: crypto.randomUUID(), parentRevisionId: 'r' }, recordOptions())).document.roots
    }
    const missing = (at: string) => ({ code: 'validation', field: `${at}.fieldGroups.block_badges.code` })
    expect(await set(writer, badge('a', { note: 'Three' }))).toEqual([badge('a', { note: 'Three' })])
    for (const actor of [writer, system]) await expect(set(actor, badge('z', { note: 'Three' }))).rejects.toMatchObject(missing('roots.0'))
    expect(await set(system, badge('a', { code: 'A1', note: 'Three' }))).toEqual([badge('a', { code: 'A1', note: 'Three' })])
    for (const actor of [writer, system]) await expect(set(actor, badge('a', { note: 'Three' }))).rejects.toMatchObject(missing('roots.0'))

    const long = 'x'.repeat(700_000)
    expect(await save(system, badge('a', { code: 'A1', note: long }), badge('b', { code: 'B1', note: long }))).toHaveLength(2)
    expect(await save(system, badge('a', { code: 'A1', note: 'Short' }))).toHaveLength(1)
  })

  it('asks for a cloneResolver when a clone field in a block changed, and leaves one that stayed the same alone', async () => {
    const writer = { userId: 'writer', capabilities: ['fields.edit'] }, ref = { type: 'content', id: 'entry-5' }
    const price = { key: 'price', name: 'price', label: 'Price', type: 'number', readOnly: true, settings: {} } as const
    const note = { key: 'note', name: 'note', label: 'Note', type: 'text', settings: {} } as const
    const copy = { key: 'copy', name: 'copy', label: 'Copy', type: 'clone', settings: { sourceGroupKeys: ['block_prices'] } } as const
    await registerFieldGroups(db, [{ ...group, key: 'block_copies', title: 'Copies', fields: [note, copy, { key: 'rows', name: 'rows', label: 'Rows', type: 'repeater', settings: { fields: [copy] } }] }])
    const codeBlocks = [defineFieldBlock({ key: 'copies', title: 'Copies', fieldGroupKeys: ['block_copies'], supports: { innerBlocks: true } })]
    const looking = recordOptions({ cloneResolver: { resolve: () => [price, note] } }), without = recordOptions()
    const copies = (id: string, values: object, ...children: InlineBlockNode[]): InlineBlockNode =>
      ({ kind: 'inline', id, type: 'copies', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'block_copies', definitionRevision: 1, values: { ...values } }], children })
    const page = (text: string, own = 5, inRow = 5, inside = 5) =>
      copies('a', { note: text, copy: { price: own }, rows: [{ rowId: 'x', values: { copy: { price: inRow } } }] }, copies('b', { copy: { price: inside } }))
    const stored = () => getBlockDocument(db, writer, { ref }, without), saved = async () => (await stored())!.document.roots
    const save = async (roots: InlineBlockNode[], options = without, actor: Actor = writer) => {
      const registry = await resolveFieldBlocks(db, { codeBlocks }), expectedVersion = (await stored())?.version ?? EMPTY_BLOCK_DOCUMENT_VERSION
      const document = await validateBlockDocument({ version: 1, roots }, registry, noReusable, { ...looking, actor }, DEFAULT_BLOCK_POLICY)
      return setBlockDocument(db, actor, { ref, document, registry, expectedVersion, operationId: crypto.randomUUID(), parentRevisionId: 'r' }, options)
    }
    const next = async () => ({ ref, expectedVersion: (await getValues(db, ref)).version, operationId: crypto.randomUUID(), parentRevisionId: 'r' })
    const at = 'fieldGroups.block_copies', asks = (field: string) => ({ code: 'capability-unavailable', field })

    await save([page('Old')], without, system)
    const { id: revisionId } = await captureFieldsRevision(db, writer, await next(), without)
    const back = async (options = without) => restoreFieldsRevision(db, writer, { ...await next(), revisionId }, options)
    await save([page('New')])
    await expect(save([page('New', 6)])).rejects.toMatchObject(asks(`roots.0.${at}.copy`))
    await expect(save([page('New', 5, 6)])).rejects.toMatchObject(asks(`roots.0.${at}.rows.0.copy`))
    await expect(save([page('New', 5, 5, 6)])).rejects.toMatchObject(asks(`roots.0.children.0.${at}.copy`))
    await expect(save([page('New'), copies('c', { copy: { price: 5 } })])).rejects.toMatchObject(asks(`roots.1.${at}.copy`))
    await expect(save([page('New', 6)], looking)).rejects.toMatchObject({ field: `roots.0.${at}.copy.price`, detail: 'is read-only' })
    expect(await saved()).toEqual([page('New')])

    expect(await back()).toMatchObject({ kept: [] })
    expect(await saved()).toEqual([page('Old')])
    await save([page('New', 5, 5, 7)], without, system)
    await expect(back()).rejects.toMatchObject(asks(`roots.0.children.0.${at}.copy`))
    expect(await back(looking)).toMatchObject({ kept: [`roots.0.children.0.${at}.copy.price`] })
    expect(await saved()).toEqual([page('Old', 5, 5, 7)])
    // The blocks are gone, so their read-only fields would start again.
    await save([], without, system)
    await expect(back()).rejects.toMatchObject(asks(`roots.0.${at}.copy`))
    expect(await saved()).toEqual([])
  })
})

describe('native field blocks', () => {
  it('creates immutable definitions and validates exact pinned group/block revisions', async () => {
    const { db } = await fixture()
    const created = await db.transaction((tx) => createFieldBlock(tx, hero, context(), { operationId: 'block:create' }))
    const replay = await db.transaction((tx) => createFieldBlock(tx, hero, context(), { operationId: 'block:create' }))
    expect(replay).toEqual(created)
    const registry = await resolveFieldBlocks(db)
    const validated = await validateBlockDocument(heroDocument(), registry, noReusable, context(), {
      maxBytes: 100_000, maxNodes: 100, maxDepth: 8, maxChildren: 20, maxAttributeBytes: 10_000,
    })
    expect(validated.roots[0]).toMatchObject({ kind: 'inline', type: 'hero', blockDefinitionRevision: 1 })
    const badPinned: BlockDocument = Object.freeze({ version: 1, roots: Object.freeze([{ kind: 'inline' as const, id: 'node-1', type: 'hero', blockDefinitionRevision: 99, fieldGroups: Object.freeze([Object.freeze({ groupKey: 'block_fields', definitionRevision: 1, values: Object.freeze({ heading: 'Hello' }) })]) }]) })
    await expect(validateBlockDocument(badPinned, registry, noReusable, context(), {
      maxBytes: 100_000, maxNodes: 100, maxDepth: 8, maxChildren: 20, maxAttributeBytes: 10_000,
    })).rejects.toMatchObject({ code: 'validation', field: 'hero' })
    const [node] = heroDocument().roots as readonly InlineBlockNode[]
    const badGroup: BlockDocument = { version: 1, roots: [{ ...node!, fieldGroups: [{ ...node!.fieldGroups[0]!, definitionRevision: 99 }] }] }
    await expect(validateBlockDocument(badGroup, registry, noReusable, context(), DEFAULT_BLOCK_POLICY)).rejects.toMatchObject({ code: 'validation', field: 'roots.0.fieldGroups.block_fields' })
    const stored: BlockDocument = { version: 1, roots: [{ kind: 'reusable', id: 'node-2', reusableId: 'r1' } as BlockDocument['roots'][number]] }
    await expect(validateBlockDocument(stored, registry, { resolve: async () => ({ document: badPinned, version: 1 }) }, context(), DEFAULT_BLOCK_POLICY)).rejects.toMatchObject({ code: 'integrity' })
  })

  it('replays one committed document write', async () => {
    const { db } = await fixture()
    await db.transaction((tx) => createFieldBlock(tx, hero, context(), { operationId: 'block:create' }))
    const registry = await resolveFieldBlocks(db)
    const validated = await validateBlockDocument(heroDocument(), registry, noReusable, context(), { maxBytes: 100_000, maxNodes: 100, maxDepth: 8, maxChildren: 20, maxAttributeBytes: 10_000 })
    const { actor, options } = person()
    const command = { ref: entry, document: validated, registry, expectedVersion: EMPTY_BLOCK_DOCUMENT_VERSION, operationId: 'block:set', parentRevisionId: 'content-revision-1' }
    const first = await setBlockDocument(db, actor, command, options)
    const replay = await db.transaction((tx) => setBlockDocument(tx, actor, command, options))
    expect(replay).toEqual(first)
    expect((await getBlockDocument(db, actor, { ref: entry }, options))?.document).toEqual(heroDocument())
  })

  it('validates nested Block media against trusted metadata for the exact reference', async () => {
    const { db } = await fixture({ ...group, fields: [{
      key: 'artwork', name: 'artwork', label: 'Artwork', type: 'group', settings: { fields: [{
        key: 'photo', name: 'photo', label: 'Photo', type: 'image',
        settings: { return: 'ref', mimeTypes: ['image/png'], maxBytes: 500, minWidth: 40 },
      }] },
    }] })
    await db.transaction((tx) => createFieldBlock(tx, hero, context(), { operationId: 'block:media' }))
    const registry = await resolveFieldBlocks(db)
    const photo = { id: 'media-1', kind: 'image' }
    const fieldGroups = [{ groupKey: group.key, definitionRevision: 1, values: { artwork: { photo } } }]
    const document: BlockDocument = { version: 1, roots: [{ kind: 'inline', id: 'node-1', type: hero.key, blockDefinitionRevision: 1, fieldGroups }] }
    const validate = (ctx: FieldsContext) => validateBlockDocument(document, registry, noReusable, ctx, {
      maxBytes: 100_000, maxNodes: 100, maxDepth: 8, maxChildren: 20, maxAttributeBytes: 10_000,
    })
    await expect(validate(context())).rejects.toMatchObject({ field: 'mediaMetadata' })
    await expect(validate({ ...context(), mediaMetadata: { resolve: async () => undefined } })).rejects.toMatchObject({ field: 'mediaMetadata' })
    const metadata = { mimeType: 'image/png', bytes: 400, width: 60, height: 30 }
    await expect(validate({ ...context(), mediaMetadata: {
      resolve: async (ref) => { expect(ref).toEqual(photo); return metadata },
    } })).resolves.toMatchObject({ roots: [{ fieldGroups }] })
    await expect(validate({ ...context(), mediaMetadata: {
      resolve: async () => ({ ...metadata, width: 39 }),
    } })).rejects.toMatchObject({ field: 'value' })

    await db.transaction((tx) => createFieldBlock(tx, { ...card, supports: { innerBlocks: true } }, context(), { operationId: 'block:card' }))
    const patch = { template: document.roots, templateLock: 'all' as const }
    const change = { key: card.key, expectedVersion: 1, patch, strategy: { kind: 'reject' as const } }
    await expect(previewFieldBlockChange(db, context(), change)).rejects.toMatchObject({ field: 'mediaMetadata' })
    const available = { ...context(), mediaMetadata: { resolve: async () => metadata } }
    const preview = await previewFieldBlockChange(db, available, change)
    const apply = { impactToken: preview.token, operationId: 'block:template-media', strategy: change.strategy }
    await expect(db.transaction((tx) => applyFieldBlockChange(tx, context(), apply, {}))).rejects.toMatchObject({ field: 'mediaMetadata' })
    const current = await resolveFieldBlocks(db)
    expect(current.blocks.get(card.key)).toMatchObject({ version: 1 })
    expect(current.blocks.get(card.key)?.template).toBeUndefined()
    await expect(db.transaction((tx) => applyFieldBlockChange(tx, available, apply, {}))).resolves.toMatchObject({ version: 2, ...patch })
  })

  it('checks a template that nests an unpersisted code block against the code blocks the preview receives', async () => {
    const { db } = await fixture()
    await db.transaction((tx) => createFieldBlock(tx, { ...card, supports: { innerBlocks: true } }, context(), { operationId: 'block:card-code' }))
    const codeBlocks = [defineFieldBlock(hero)]
    const patch = { template: heroDocument().roots, templateLock: 'all' as const }
    const change = { key: card.key, expectedVersion: 1, patch, strategy: { kind: 'reject' as const } }
    await expect(previewFieldBlockChange(db, context(), change)).rejects.toMatchObject({
      code: 'validation', detail: 'block template references missing definition',
    })
    const preview = await previewFieldBlockChange(db, context(), change, { codeBlocks })
    const apply = { impactToken: preview.token, operationId: 'block:code-template', strategy: change.strategy }
    await expect(db.transaction((tx) => applyFieldBlockChange(tx, context(), apply, { codeBlocks }))).resolves.toMatchObject({ version: 2, ...patch })
  })

  it('rejects reusable cycles and parent-rule violations before a document is branded', async () => {
    const { db } = await fixture()
    await db.transaction((tx) => createFieldBlock(tx, hero, context(), { operationId: 'block:create-hero' }))
    await db.transaction((tx) => createFieldBlock(tx, { ...card, parent: ['hero'] }, context(), { operationId: 'block:create-card' }))
    const registry = await resolveFieldBlocks(db)
    await expect(validateBlockDocument(heroDocument('card'), registry, noReusable, context(), { maxBytes: 100_000, maxNodes: 100, maxDepth: 8, maxChildren: 20, maxAttributeBytes: 10_000 })).rejects.toMatchObject({ code: 'validation' })
    const loop: BlockDocument = Object.freeze({ version: 1, roots: Object.freeze([{ kind: 'reusable' as const, id: 'reuse-node', reusableId: 'loop' }]) })
    const resolver: ReusableBlockResolver = Object.freeze({ resolve: async () => ({ document: loop, version: 1 }) })
    await expect(validateBlockDocument(loop, registry, resolver, context(), { maxBytes: 100_000, maxNodes: 100, maxDepth: 8, maxChildren: 20, maxAttributeBytes: 10_000 })).rejects.toMatchObject({ code: 'validation' })
  })

  it('maps current documents while preserving immutable historical revision bytes', async () => {
    const { db } = await fixture()
    await db.transaction((tx) => createFieldBlock(tx, hero, context(), { operationId: 'block:create-hero' }))
    await db.transaction((tx) => createFieldBlock(tx, card, context(), { operationId: 'block:create-card' }))
    const registry = await resolveFieldBlocks(db)
    const validated = await validateBlockDocument(heroDocument(), registry, noReusable, context(), { maxBytes: 100_000, maxNodes: 100, maxDepth: 8, maxChildren: 20, maxAttributeBytes: 10_000 })
    const { actor, options } = person()
    await setBlockDocument(db, actor, { ref: entry, document: validated, registry, expectedVersion: EMPTY_BLOCK_DOCUMENT_VERSION, operationId: 'block:set', parentRevisionId: 'content-revision-1' }, options)
    const snapshot = heroDocument()
    await db.execute(sql`INSERT INTO field_revisions (id,entity_type,entity_id,parent_revision_id,kind,definition_versions,values,block_document,created_at,created_by,source_version) VALUES (${crypto.randomUUID()},${ref.entityType},${ref.entityId},'content-revision-1','revision',${JSON.stringify({ 'block:hero': 1, 'group:block_fields': 1 })},${JSON.stringify({})},${JSON.stringify(snapshot)},${new Date().toISOString()},'editor-1','v1')`)

    const impact = await previewFieldBlockChange(db, context(), { key: 'hero', expectedVersion: 1, deactivate: true, strategy: { kind: 'mapDefinition', replacementKey: 'card' } })
    expect(impact.incompatibilities).toEqual([])
    await db.transaction((tx) => applyFieldBlockChange(tx, context(), { impactToken: impact.token, operationId: 'block:map', strategy: { kind: 'mapDefinition', replacementKey: 'card' } }, {}))

    expect((await getBlockDocument(db, actor, { ref: entry }, options))?.document.roots[0]).toMatchObject({ kind: 'inline', type: 'card' })
    const revisions = await db.transaction((tx) => tx.execute<{ blockDocument: unknown }>(sql`SELECT block_document AS "blockDocument" FROM field_revisions WHERE entity_type=${ref.entityType} AND entity_id=${ref.entityId}`))
    const historical = typeof revisions[0]!.blockDocument === 'string' ? JSON.parse(revisions[0]!.blockDocument) : revisions[0]!.blockDocument
    expect(historical).toEqual(snapshot)
  })
})
