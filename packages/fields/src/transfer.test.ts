import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertCan, type Actor } from '@openprim/util/actor'
import { DEFAULT_BLOCK_POLICY, defineFieldBlock, EMPTY_BLOCK_DOCUMENT_VERSION, getBlockDocument, type BlockDocument, type BlockNode } from './blocks.js'
import { bothDatabases } from './d1-harness.js'
import { createFieldBlock, createFieldGroup } from './definition-calls.js'
import { registerFieldGroups } from './groups.js'
import type { FieldsExportManifest } from './import.js'
import { pushSchema } from './migrate.js'
import { rowsOf } from './one-write.js'
import { recordOptions, saveBlocks } from './record-options.js'
import { getValues, setValues } from './record-values.js'
import { captureFieldsRevision, listFieldsRevisions } from './revisions.js'
import type { FieldGroup } from './schema.js'
import {
  continueFieldsImport, exportFields, getFieldsImport, previewFieldsImport, publishFieldsImport, startFieldsImport, undoFieldsImport, type FieldsImportJob, type FieldsImportOptions,
} from './transfer.js'

const admin: Actor = { userId: 'admin', capabilities: ['fields.edit'] }
const about: FieldGroup = {
  key: 'about', title: 'About', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'content' }]],
  fields: [{ key: 'headline', name: 'headline', label: 'Headline', type: 'text', settings: {} }],
}
const teaser: FieldGroup = {
  key: 'teaser', title: 'Teaser', active: true, location: [[{ parameter: 'surface', operator: 'eq', value: 'block' }]],
  fields: [{ key: 'heading', name: 'heading', label: 'Heading', type: 'text', settings: {} }],
}
/** In the code of the app, so it is not in the file. */
const hero = defineFieldBlock({ key: 'hero', title: 'Hero', fieldGroupKeys: ['teaser'], supports: { innerBlocks: true } })
const card = { key: 'card', title: 'Card', fieldGroupKeys: ['teaser'] }
const block = (id: string, type: string, children?: BlockNode[]): BlockNode =>
  ({ kind: 'inline', id, type, blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'teaser', definitionRevision: 1, values: { heading: id } }], ...(children ? { children } : {}) })
const pageBlocks: BlockDocument = { version: 1, roots: [block('hero-1', 'hero', [block('card-1', 'card')])] }

const authorization = { assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'v1' }) }
const options: FieldsImportOptions = { authorization, codeBlocks: [hero] }
const entry = { type: 'content', id: 'entry-1' }
const targets = await bothDatabases()

describe.each((await bothDatabases()).map(([name, from], index) => [name, from, targets[index]![1]] as const))('moving fields on %s', (name, from, to) => {
  beforeAll(async () => {
    for (const { db } of [from, to]) await pushSchema(db)
    await registerFieldGroups(from.db, [about, teaser])
    await createFieldBlock(from.db, admin, { definition: card, operationId: 'card' }, { authorization })
    await setValues(from.db, admin, entry, { about: { headline: 'Hello' } })
    await saveBlocks(from.db, admin, { ref: entry, document: pageBlocks, version: EMPTY_BLOCK_DOCUMENT_VERSION, parentRevisionId: 'v1' }, { codeBlocks: [hero] })
    const { version } = await getValues(from.db, entry)
    await captureFieldsRevision(from.db, admin, { ref: entry, expectedVersion: version, operationId: 'keep', parentRevisionId: 'v1' }, recordOptions())
  })
  afterAll(async () => { for (const { teardown } of [from, to]) await teardown() })

  const read = () => exportFields(from.db, admin, { records: [entry], revisions: true, blocks: true }, options)
  const stage = async (file: FieldsExportManifest, id: string = crypto.randomUUID(), onConflict?: 'refuse' | 'keep' | 'replace'): Promise<FieldsImportJob> => {
    let job = await startFieldsImport(to.db, admin, { file, id, onConflict }, options)
    while (job.state === 'applying') job = await continueFieldsImport(to.db, admin, { id, file }, options)
    return job
  }
  const headline = async () => (await getValues(to.db, entry)).values
  const blocksThere = async () => (await getBlockDocument(to.db, admin, { ref: entry }, options))?.document.roots ?? null

  it('brings values, blocks and versions, shows them when it is published, and takes them back', async () => {
    const file = JSON.parse(JSON.stringify(await read())) as FieldsExportManifest
    expect(file.definitions.blocks.map(({ key }) => key)).toEqual(['card'])
    expect(await previewFieldsImport(to.db, admin, { file }, options)).toEqual({ conflicts: [], counts: expect.objectContaining({ entities: 1, revisions: 1, blockDocuments: 1 }) })

    const job = await stage(file)
    expect(job.state).toBe('staged')
    expect(await startFieldsImport(to.db, admin, { file, id: job.id }, options)).toEqual(job)
    expect([await headline(), await blocksThere()]).toEqual([{}, null])

    for (let time = 1; time <= 2; time++) expect(await publishFieldsImport(to.db, admin, { id: job.id }, options)).toEqual({ id: job.id, state: 'published' })
    expect(await headline()).toEqual({ about: { headline: 'Hello' } })
    expect(await blocksThere()).toEqual(pageBlocks.roots)
    expect((await listFieldsRevisions(to.db, admin, { ref: entry, limit: 5 }, options)).items).toMatchObject([{ values: { about: { headline: 'Hello' } }, blockDocument: pageBlocks }])

    for (let time = 1; time <= 2; time++) expect(await undoFieldsImport(to.db, admin, { id: job.id }, options)).toEqual({ id: job.id, state: 'undone' })
    expect([await headline(), await blocksThere()]).toEqual([{}, null])
  }, 90_000)

  it('keeps a block that is switched off', async () => {
    await from.db.execute(sql`UPDATE field_block_definitions SET active = false WHERE key = 'card'`)
    const file = await read(), { id } = await stage(file)
    await from.db.execute(sql`UPDATE field_block_definitions SET active = true WHERE key = 'card'`)
    expect(file.definitions.blocks).toEqual([])
    await publishFieldsImport(to.db, admin, { id }, options)
    expect(await blocksThere()).toEqual(pageBlocks.roots)
    await undoFieldsImport(to.db, admin, { id }, options)
  }, 90_000)

  it('takes a document that is larger than the default policy allows', async () => {
    const big = { type: 'content', id: 'big' }, roots = Array.from({ length: DEFAULT_BLOCK_POLICY.maxChildren + 1 }, (_, index) => block(`card-${index}`, 'card'))
    await saveBlocks(from.db, admin, { ref: big, document: { version: 1, roots }, version: EMPTY_BLOCK_DOCUMENT_VERSION, parentRevisionId: 'v1' }, { blockPolicy: { ...DEFAULT_BLOCK_POLICY, maxChildren: 400 } })
    const file = await exportFields(from.db, admin, { records: [big], blocks: true }, options)
    expect(await stage(file)).toMatchObject({ state: 'staged' })
  }, 90_000)

  it('starts nothing when the file needs something that is not here', async () => {
    const file = await read(), without = { authorization }
    const missingBlock = { section: 'definitions', sourceKey: 'block:hero@1', kind: 'missingDependency' }
    expect((await previewFieldsImport(to.db, admin, { file }, without)).conflicts).toContainEqual(missingBlock)
    await expect(startFieldsImport(to.db, admin, { file }, without)).rejects.toMatchObject({ code: 'validation', publicError: { status: 422 } })

    const [document] = file.blockDocuments!, shared: BlockNode = { kind: 'reusable', id: 'shared', reusableId: crypto.randomUUID() }
    const withShared = { ...file, blockDocuments: [{ ...document!, document: { version: 1 as const, roots: [...document!.document.roots, shared] } }] }
    expect((await previewFieldsImport(to.db, admin, { file: withShared }, options)).conflicts).toEqual([{ section: 'blockDocuments', sourceKey: `reusableBlock:${shared.reusableId}`, kind: 'missingDependency' }])
    await expect(startFieldsImport(to.db, admin, { file: withShared }, options)).rejects.toMatchObject({ code: 'validation', message: expect.stringContaining(shared.reusableId) })
  }, 90_000)

  it('refuses another file, a step too early, and a person who may not do it', async () => {
    const file = await read(), id = crypto.randomUUID(), other = { ...file, entities: [] }
    await startFieldsImport(to.db, admin, { file, id }, options)
    await expect(startFieldsImport(to.db, admin, { file: other, id }, options)).rejects.toMatchObject({ code: 'operation-conflict' })
    await expect(continueFieldsImport(to.db, admin, { id, file: other }, options)).rejects.toMatchObject({ code: 'operation-conflict', field: 'file' })
    await expect(publishFieldsImport(to.db, admin, { id }, options)).rejects.toMatchObject({ code: 'stale-journal' })
    const refusing: FieldsImportOptions = { ...options, authorization: { ...authorization, assert: () => { throw new Error('no') } } }
    await expect(getFieldsImport(to.db, admin, { id }, refusing)).rejects.toMatchObject({ code: 'access-denied' })
    expect(await getFieldsImport(to.db, admin, { id }, options)).toEqual({ id, state: 'applying' })
    expect(await undoFieldsImport(to.db, admin, { id }, options)).toEqual({ id, state: 'undone' })
    expect(await getFieldsImport(to.db, admin, { id: crypto.randomUUID() }, options)).toBeNull()
  }, 90_000)

  it('says at once when one record is too long for D1, and PostgreSQL takes it', async () => {
    const file = await read(), [document] = file.blockDocuments!, heading = 'x'.repeat(600_000)
    const roots = [1, 2, 3, 4].map((n): BlockNode => ({ kind: 'inline', id: `card-${n}`, type: 'card', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'teaser', definitionRevision: 1, values: { heading } }] }))
    const large = { ...file, blockDocuments: [{ ...document!, document: { version: 1 as const, roots } }] }, { tooBig } = await previewFieldsImport(to.db, admin, { file: large }, options)
    if (name === 'PostgreSQL') {
      expect(tooBig).toBeUndefined()
      return
    }
    expect(tooBig).toMatch(/blockDocuments content:entry-1 takes 2\.41 MB of 1\.95 MB in one row/)
    const id = crypto.randomUUID()
    await expect(startFieldsImport(to.db, admin, { file: large, id }, options)).rejects.toMatchObject({ code: 'limit', message: tooBig, publicError: { status: 413 } })
    expect(await getFieldsImport(to.db, admin, { id }, options)).toBeNull()
  }, 90_000)

  it('brings a file that is longer than one row of D1, with many versions, and takes it back', async () => {
    const file = await read(), [record] = file.entities!, [version] = file.revisions!, text = 'x'.repeat(600_000), ids = [1, 2, 3, 4].map((n) => `long-${n}`)
    const large: FieldsExportManifest = {
      ...file, blockDocuments: [], entities: ids.map((entityId) => ({ ...record!, sourceRef: { entityType: 'content', entityId }, values: { about: { headline: `${text}${entityId}` } } })),
      revisions: Array.from({ length: 460 }, (_, index) => ({ ...version!, sourceRevisionKey: `version-${index}`, createdAt: new Date(index).toISOString() })),
    }
    const seen = async () => Promise.all(ids.map(async (id) => (await getValues(to.db, { type: 'content', id })).values))
    expect((await previewFieldsImport(to.db, admin, { file: large }, options)).tooBig).toBeUndefined()
    const { id } = await stage(large)
    expect(await seen()).toEqual(ids.map(() => ({})))
    await publishFieldsImport(to.db, admin, { id }, options)
    expect((await seen()).map((values) => String(values.about?.headline).slice(600_000))).toEqual(ids)
    expect(await undoFieldsImport(to.db, admin, { id }, options)).toEqual({ id, state: 'undone' })
    expect(await seen()).toEqual(ids.map(() => ({})))
  }, 180_000)

  it('keeps a group that is different here, and brings the values with their version of it', async () => {
    const file = await read(), current = () => to.db.execute(sql`SELECT current_revision AS revision, canonical_hash AS hash FROM field_group_definitions WHERE key = 'about'`)
    await registerFieldGroups(to.db, [{ ...about, title: 'Another one' }])
    const before = await current(), { conflicts } = await previewFieldsImport(to.db, admin, { file, onConflict: 'keep' }, options)
    expect(conflicts.filter(({ kind }) => kind !== 'exists')).toEqual([])
    const { id } = await stage(file, crypto.randomUUID(), 'keep')
    await publishFieldsImport(to.db, admin, { id }, options)
    expect([await headline(), await blocksThere(), await current()]).toEqual([{ about: { headline: 'Hello' } }, pageBlocks.roots, before])
    await undoFieldsImport(to.db, admin, { id }, options)
    expect([await headline(), await blocksThere(), await current()]).toEqual([{}, null, before])
  }, 90_000)

  it('takes a file to a site with the same definitions, and then keeps the whole record', async () => {
    await registerFieldGroups(to.db, [about, teaser])
    await createFieldBlock(to.db, admin, { definition: card, operationId: 'card' }, { authorization })
    const definitions = () => to.db.execute(sql`SELECT 'group' AS kind, key, origin, current_revision AS revision FROM field_group_definitions UNION ALL SELECT 'block', key, origin, current_revision FROM field_block_definitions ORDER BY kind, key`)
    const file = await read(), before = await definitions()
    expect((await previewFieldsImport(to.db, admin, { file }, options)).conflicts).toEqual([])
    const first = await stage(file)
    await publishFieldsImport(to.db, admin, { id: first.id }, options)
    expect([await headline(), await blocksThere(), await definitions()]).toEqual([{ about: { headline: 'Hello' } }, pageBlocks.roots, before])

    expect((await previewFieldsImport(to.db, admin, { file }, options)).conflicts.map(({ section, kind }) => [section, kind])).toEqual([['entities', 'exists'], ['blockDocuments', 'exists']])
    await expect(startFieldsImport(to.db, admin, { file }, options)).rejects.toMatchObject({ code: 'validation', field: 'file' })

    await setValues(to.db, admin, entry, { about: { headline: 'Mine' } })
    const versions = async () => (await listFieldsRevisions(to.db, admin, { ref: entry, limit: 20 }, options)).items, kept = await versions()
    const again = await stage(file, crypto.randomUUID(), 'keep')
    await publishFieldsImport(to.db, admin, { id: again.id }, options)
    expect([await headline(), await versions()]).toEqual([{ about: { headline: 'Mine' } }, kept])
  }, 90_000)

  it('does not add anything to a record that is kept without fields', async () => {
    const other = { type: 'content', id: 'empty' }
    await setValues(from.db, admin, other, { about: { headline: 'There' } })
    const file = await exportFields(from.db, admin, { records: [other] }, options), input = { file, onConflict: 'keep', keepRecords: [other] } as const
    expect((await previewFieldsImport(to.db, admin, input, options)).counts).toMatchObject({ entities: 0 })
    const { id } = await startFieldsImport(to.db, admin, input, options)
    let job: FieldsImportJob
    do job = await continueFieldsImport(to.db, admin, { id }, options)
    while (job.state === 'applying')
    await publishFieldsImport(to.db, admin, { id }, options)
    expect((await getValues(to.db, other)).values).toEqual({})
  }, 90_000)

  it('names the right that is missing', async () => {
    const asking: FieldsImportOptions = { ...options, authorization: { ...authorization, assert: (actor) => assertCan(actor, 'fields.import') } }
    await expect(previewFieldsImport(to.db, admin, { file: await read() }, asking)).rejects.toMatchObject({ code: 'access-denied', message: expect.stringContaining('fields.import'), publicError: { status: 403 } })
  }, 90_000)

  it('takes a new version of a group from the code after an import left other versions', async () => {
    await to.db.execute(sql`INSERT INTO field_definition_versions (group_key, revision, canonical_hash, definition, origin, created_at)
      SELECT group_key, revision + 1, canonical_hash, definition, 'import', created_at FROM field_definition_versions
      WHERE group_key = 'about' AND revision = (SELECT MAX(revision) FROM field_definition_versions WHERE group_key = 'about')`)
    await registerFieldGroups(to.db, [{ ...about, title: 'A newer one' }])
    await setValues(to.db, admin, entry, { about: { headline: 'Newer' } })
    expect(await headline()).toEqual({ about: { headline: 'Newer' } })
  }, 90_000)

  it('gives a new definition the number after the versions that an import left', async () => {
    await to.db.execute(sql`INSERT INTO field_definition_versions (group_key, revision, canonical_hash, definition, origin, created_at)
      SELECT 'later', 1, canonical_hash, definition, 'import', created_at FROM field_definition_versions WHERE group_key = 'about' AND revision = 1`)
    await to.db.execute(sql`INSERT INTO field_block_definition_versions (block_key, revision, canonical_hash, definition, origin, created_at)
      SELECT 'badge', 1, canonical_hash, definition, 'import', created_at FROM field_block_definition_versions WHERE block_key = 'card' AND revision = 1`)
    expect(await createFieldGroup(to.db, admin, { definition: { ...about, key: 'later' }, operationId: 'later' }, { authorization })).toMatchObject({ key: 'later', revision: 2 })
    await createFieldBlock(to.db, admin, { definition: { ...card, key: 'badge' }, operationId: 'badge' }, { authorization })
    expect(rowsOf(await to.db.execute(sql`SELECT current_revision AS revision FROM field_block_definitions WHERE key = 'badge'`))).toEqual([{ revision: 2 }])
  }, 90_000)

  it('empties a record that is replaced where the file has nothing for it, also a required field', async () => {
    const other = { type: 'content', id: 'whole' }, must: FieldGroup = { ...about, key: 'must', fields: [{ ...about.fields[0]!, required: true }] }
    for (const { db } of [from, to]) await registerFieldGroups(db, [must])
    await setValues(to.db, admin, other, { must: { headline: 'Here' } })
    await saveBlocks(to.db, admin, { ref: other, document: pageBlocks, version: EMPTY_BLOCK_DOCUMENT_VERSION, parentRevisionId: 'v1' }, { codeBlocks: [hero] })
    const seen = async () => [(await getValues(to.db, other)).values, (await getBlockDocument(to.db, admin, { ref: other }, options))?.document.roots]
    const file = await exportFields(from.db, admin, { records: [other], blocks: true }, options), id = crypto.randomUUID()
    const { conflicts } = await previewFieldsImport(to.db, admin, { file, onConflict: 'replace', replaceRecords: [other] }, options)
    for (const section of ['entities', 'blockDocuments']) expect(conflicts).toContainEqual({ section, sourceKey: 'content:whole', kind: 'exists' })
    let job = await startFieldsImport(to.db, admin, { file, id, onConflict: 'replace', replaceRecords: [other] }, options)
    while (job.state === 'applying') job = await continueFieldsImport(to.db, admin, { id }, options)
    expect(await seen()).toEqual([{ must: { headline: 'Here' } }, pageBlocks.roots])
    await publishFieldsImport(to.db, admin, { id }, options)
    expect(await seen()).toEqual([{}, []])
    await undoFieldsImport(to.db, admin, { id }, options)
    expect(await seen()).toEqual([{ must: { headline: 'Here' } }, pageBlocks.roots])
  }, 90_000)

  it('leaves a record as it is when the file says that its fields could not be exported', async () => {
    const other = { type: 'content', id: 'left-out' }
    await registerFieldGroups(to.db, [about])
    await setValues(to.db, admin, other, { about: { headline: 'Mine' } })
    const file = await exportFields(from.db, admin, { records: [entry], blocks: true }, options)
    const partly = { ...file, entities: [], blockDocuments: [], omissions: [{ sourceRef: { entityType: 'content', entityId: other.id }, fieldPath: ['*'], reason: 'unauthorized' as const }] }
    const input = { file: partly, types: ['content'], onConflict: 'replace', replaceRecords: [other] } as const
    expect((await previewFieldsImport(to.db, admin, input, options)).counts).toMatchObject({ entities: 0, blockDocuments: 0 })
    expect((await previewFieldsImport(to.db, admin, { ...input, file: { ...partly, omissions: [] } }, options)).counts).toMatchObject({ entities: 1 })
  }, 90_000)

  it('changes a read-only field of a record that is here only for somebody with that right, and says so before', async () => {
    const chief: Actor = { ...admin, capabilities: [...admin.capabilities, 'fields.editReadOnly'] }, ref = { type: 'content', id: 'ranked' }
    const [headline] = about.fields, locked = (key: string) => ({ ...headline!, key, name: key, readOnly: true })
    const ranked: FieldGroup = { ...about, key: 'ranked', fields: [headline!, locked('rank')] }, rating: FieldGroup = { ...teaser, key: 'rating', fields: [locked('stars')] }
    const review = defineFieldBlock({ key: 'review', title: 'Review', fieldGroupKeys: ['rating'] }), codeBlocks = [hero, review], mine = { ...options, codeBlocks }
    for (const { db } of [from, to]) await registerFieldGroups(db, [about, ranked, rating])
    const document = (stars: string): BlockDocument => ({ version: 1, roots: [{ kind: 'inline', id: 'review-1', type: 'review', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'rating', definitionRevision: 1, values: { stars } }] }] })
    await setValues(from.db, chief, ref, { ranked: { headline: 'One', rank: '1' } })
    await saveBlocks(from.db, chief, { ref, document: document('1'), version: EMPTY_BLOCK_DOCUMENT_VERSION, parentRevisionId: 'v1' }, { codeBlocks })

    const file = await exportFields(from.db, admin, { records: [ref], blocks: true }, mine), [record] = file.entities!, [blocks] = file.blockDocuments!
    const given = (values: Record<string, string>, stars = '1') => ({ ...file, entities: [{ ...record!, values: { ranked: values } }], blockDocuments: [{ ...blocks!, document: document(stars) }] })
    const staged = async (actor: Actor, changed: FieldsExportManifest, onConflict: 'keep' | 'replace') => {
      let job = await startFieldsImport(to.db, actor, { file: changed, onConflict }, mine)
      while (job.state === 'applying') job = await continueFieldsImport(to.db, actor, { id: job.id }, mine)
      return job
    }
    const seen = async () => {
      const [block] = (await getBlockDocument(to.db, admin, { ref }, mine))!.document.roots
      return [(await getValues(to.db, ref)).values.ranked, block?.kind === 'inline' && block.fieldGroups[0]?.values]
    }

    // A new record comes with all its values, and what stays the same needs no right.
    await publishFieldsImport(to.db, admin, await staged(admin, file, 'keep'), mine)
    await publishFieldsImport(to.db, admin, await staged(admin, given({ headline: 'Two', rank: '1' }), 'replace'), mine)
    const before = await seen()
    expect(before).toEqual([{ headline: 'Two', rank: '1' }, { stars: '1' }])

    for (const [changed, section, at] of [
      [given({ headline: 'Two', rank: '2' }), 'entities', 'ranked.rank'], [given({ headline: 'Two' }), 'entities', 'ranked.rank'],
      [given({ headline: 'Two', rank: '1' }, '2'), 'blockDocuments', 'roots.0.fieldGroups.rating.stars'],
    ] as const) {
      const { conflicts } = await previewFieldsImport(to.db, admin, { file: changed, onConflict: 'replace' }, mine)
      expect(conflicts.filter(({ kind }) => kind !== 'exists')).toEqual([{ section, sourceKey: `content:ranked ${at}`, kind: 'unauthorized' }])
      await expect(startFieldsImport(to.db, admin, { file: changed, onConflict: 'replace' }, mine)).rejects.toMatchObject({ code: 'access-denied', message: expect.stringContaining('fields.editReadOnly'), publicError: { status: 403 } })
      expect((await previewFieldsImport(to.db, chief, { file: changed, onConflict: 'replace' }, mine)).conflicts.filter(({ kind }) => kind !== 'exists')).toEqual([])
    }

    // Somebody else publishes it, or takes it back.
    const { id } = await staged(chief, given({ headline: 'Three', rank: '3' }, '3'), 'replace')
    await expect(publishFieldsImport(to.db, admin, { id }, mine)).rejects.toMatchObject({ code: 'access-denied' })
    expect(await seen()).toEqual(before)
    await publishFieldsImport(to.db, chief, { id }, mine)
    await expect(undoFieldsImport(to.db, admin, { id }, mine)).rejects.toMatchObject({ code: 'access-denied' })
    expect(await seen()).toEqual([{ headline: 'Three', rank: '3' }, { stars: '3' }])
    await undoFieldsImport(to.db, chief, { id }, mine)
    expect(await seen()).toEqual(before)
  }, 180_000)

  it('says how many records one file takes', async () => {
    const records = Array.from({ length: 10_001 }, (_, index) => ({ type: 'content', id: `entry-${index}` }))
    await expect(exportFields(from.db, admin, { records }, options)).rejects.toMatchObject({ code: 'too-large', message: expect.stringContaining('10,000'), publicError: { status: 413 } })
  }, 90_000)

  it('takes back rows of a field when the name of another one begins alike', async () => {
    const [headline] = about.fields, mixed: FieldGroup = { ...about, key: 'mixed', fields: [
      { key: 'rows', name: 'rows', label: 'Rows', type: 'repeater', settings: { fields: [headline!] } }, { ...headline!, key: 'rows_two', name: 'rows_two' },
    ] }
    await registerFieldGroups(from.db, [mixed])
    const file = await exportFields(from.db, admin, { records: [entry] }, options), ref = { type: 'content', id: 'alike' }
    const values = { mixed: { rows: [{ rowId: 'one', values: { headline: 'Row' } }], rows_two: 'Text' } }
    const { id } = await stage({ ...file, entities: [{ sourceRef: { entityType: 'content', entityId: ref.id }, values, definitionVersions: { mixed: 1 } }] }, crypto.randomUUID(), 'keep')
    await publishFieldsImport(to.db, admin, { id }, options)
    expect((await getValues(to.db, ref)).values).toMatchObject({ mixed: { rows_two: 'Text' } })
    expect(await undoFieldsImport(to.db, admin, { id }, options)).toEqual({ id, state: 'undone' })
    expect((await getValues(to.db, ref)).values).toEqual({})
  }, 90_000)

  it('takes back a definition that is longer than a statement of D1 can be', async () => {
    const [headline] = about.fields, long: FieldGroup = { ...about, key: 'long', title: 'Before', fields: Array.from({ length: 30 }, (_, n) => ({ ...headline!, key: `text_${n}`, name: `text_${n}`, label: 'x'.repeat(4_000) })) }
    await registerFieldGroups(to.db, [long])
    await registerFieldGroups(from.db, [{ ...long, title: 'After' }])
    const title = async () => {
      const [row] = rowsOf<{ definition: unknown }>(await to.db.execute(sql`SELECT definition FROM field_group_definitions WHERE key = 'long'`)), { definition } = row!
      return ((typeof definition === 'string' ? JSON.parse(definition) : definition) as FieldGroup).title
    }
    const { id } = await stage(await exportFields(from.db, admin, { groups: ['long'], records: [entry] }, options), crypto.randomUUID(), 'replace')
    await publishFieldsImport(to.db, admin, { id }, options)
    expect(await title()).toBe('After')
    await undoFieldsImport(to.db, admin, { id }, options)
    expect(await title()).toBe('Before')
  }, 90_000)

  it('brings a long repeater in the order of its rows, up to the 1,000 parts that a group can have', async () => {
    const [headline] = about.fields, name = (n: number) => `text_${n}`
    const wide: FieldGroup = { ...about, key: 'wide', fields: [{ key: 'rows', name: 'rows', label: 'Rows', type: 'repeater', settings: { fields: Array.from({ length: 30 }, (_, n) => ({ ...headline!, key: name(n), name: name(n) })) } }] }
    await registerFieldGroups(from.db, [wide])
    const file = await exportFields(from.db, admin, { groups: ['wide'] }, options), ref = { type: 'content', id: 'wide' }
    const given = (rows: number): FieldsExportManifest => ({ ...file, entities: [{
      sourceRef: { entityType: 'content', entityId: ref.id }, definitionVersions: { wide: 1 },
      values: { wide: { rows: Array.from({ length: rows }, (_, row) => ({ rowId: `r${row}`, values: Object.fromEntries(Array.from({ length: 30 }, (_each, n) => [name(n), `${row}.${n}`])) })) } },
    }] })
    // The repeater, 32 rows and 960 fields. That is more than one statement writes on PostgreSQL.
    const long = given(32), { id } = await stage(long)
    await publishFieldsImport(to.db, admin, { id }, options)
    expect((await getValues(to.db, ref)).values).toEqual(long.entities![0]!.values)
    await undoFieldsImport(to.db, admin, { id }, options)
    expect((await getValues(to.db, ref)).values).toEqual({})

    const tooLong = async () => publishFieldsImport(to.db, admin, { id: (await stage(given(100))).id }, options)
    await expect(tooLong()).rejects.toThrow('maximum materialized node count 1000')
    expect((await getValues(to.db, ref)).values).toEqual({})
  }, 90_000)
})
