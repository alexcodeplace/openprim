import type { PortableQuerier } from '@openprim/db/d1'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Actor } from '@openprim/util/actor'
import { defineFieldBlock, type BlockDocument } from './blocks.js'
import { bothDatabases } from './d1-harness.js'
import { registerFieldGroups } from './groups.js'
import type { FieldsExportManifest } from './import.js'
import { pushSchema } from './migrate.js'
import type { SimpleFieldGroup } from './model.js'
import { recordFields } from './record-fields.js'
import { recordFieldsTransfer, type RecordFieldsTransferInput } from './record-fields-transfer.js'
import { recordOptions } from './record-options.js'
import { setValues } from './record-values.js'
import { listFieldsRevisions } from './revisions.js'
import type { FieldGroup, FieldsSchema } from './schema.js'

const facts: SimpleFieldGroup = {
  key: 'facts', label: 'Facts', location: { entityType: 'product' },
  fields: [
    { type: 'text', key: 'name', label: 'Name' },
    { type: 'relationship', key: 'like', label: 'Like', targetEntityType: 'product' },
    { type: 'relationship', key: 'maker', label: 'Maker', targetEntityType: 'vendor' },
  ],
}
const teaser: FieldGroup = {
  key: 'teaser', title: 'Teaser', active: true, location: [[{ parameter: 'surface', operator: 'eq', value: 'block' }]],
  fields: [{ key: 'heading', name: 'heading', label: 'Heading', type: 'text', settings: {} }],
}
const hero = defineFieldBlock({ key: 'hero', title: 'Hero', fieldGroupKeys: ['teaser'] })
const blocks: BlockDocument = { version: 1, roots: [{ kind: 'inline', id: 'top', type: 'hero', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'teaser', definitionRevision: 1, values: { heading: 'Hello' } }] }] }

const admin: Actor = { userId: 'admin', capabilities: ['fields.edit'] }
const authorization = { assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'v1' }) }
const parts = recordFields({ codeBlocks: [hero] })
const transfer = recordFieldsTransfer({
  authorization, codeBlocks: [hero],
  // It is never asked for a product, because those are the records of the file.
  remap: { entity: async (ref) => ({ ...ref, entityId: `our-${ref.entityId}` }) },
})
const oak = { type: 'product', id: 'oak' }, ash = { type: 'product', id: 'ash' }, bare = { type: 'product', id: 'bare' }
const here = (id: string) => ({ type: 'product', id: `new-${id}` })
const targets = await bothDatabases()

describe.each((await bothDatabases()).map(([name, from], index) => [name, from, targets[index]![1]] as const))('moving the fields of records on %s', (_name, from, to) => {
  beforeAll(async () => {
    for (const { db } of [from, to]) {
      await pushSchema(db)
      await registerFieldGroups(db, [facts, teaser])
    }
    const link = (entityType: string, id: string) => [{ entityType, id }]
    await parts.save(from.db, admin, oak, { fields: { facts: { name: 'Oak', like: link('product', 'ash'), maker: link('vendor', 'v1') } }, blocks }, {})
    await parts.save(from.db, admin, ash, { fields: { facts: { name: 'Ash', like: link('product', 'elm') } } }, {})
    const { version } = await parts.read(from.db, admin, oak)
    await parts.save(from.db, admin, oak, { fields: { facts: { name: 'Old oak' } } }, { version, keepAs: 'version-1' })
  })
  afterAll(async () => { for (const { teardown } of [from, to]) await teardown() })

  const read = async (): Promise<FieldsExportManifest> => {
    const { file, complete } = await transfer.export(from.db, admin, { records: [oak, ash, bare], revisions: true })
    expect(complete).toBe(true)
    return JSON.parse(JSON.stringify(file))
  }
  const input = (file: FieldsExportManifest, more: Partial<RecordFieldsTransferInput> = {}): RecordFieldsTransferInput => ({
    file, onConflict: 'refuse', type: 'product',
    idHere: (kind, id) => kind === 'term' || id === 'elm' ? undefined : `new-${id}`,
    ...more,
  })
  const bring = async (given: RecordFieldsTransferInput) => {
    const id = crypto.randomUUID()
    let { state } = await transfer.start(to.db, admin, { id, ...given })
    while (state === 'applying') ({ state } = await transfer.continue(to.db, admin, { id, file: given.file }))
    expect(await transfer.get(to.db, admin, { id })).toMatchObject({ state: 'staged' })
    return id
  }
  const seen = async (id: string) => { const { fields, blocks: document } = await parts.read(to.db, admin, here(id)); return { fields, blocks: document } }
  const versions = async (db: PortableQuerier<FieldsSchema>, ref: typeof oak, parentRevisionId: string) =>
    (await listFieldsRevisions(db, admin, { ref, limit: 5, parentRevisionId }, recordOptions())).items

  it('names the records of a file, and leaves out the ones without fields', async () => {
    const file = await read()
    expect(file.entities!.map(({ sourceRef }) => sourceRef.entityId).sort()).toEqual(['ash', 'oak'])
    const records = transfer.recordsIn(file)
    expect([...new Set(records.map(({ type, id }) => `${type} ${id}`))].sort()).toEqual(['product ash', 'product oak'])
    expect(transfer.recordsIn({ ...file, entities: [], blockDocuments: [] })).toEqual([oak])
    for (const broken of [{ ...file, entities: 'x' }, { ...file, revisions: [null] }, { ...file, blockDocuments: [{ sourceRef: { entityType: 'product' } }] }]) {
      expect(() => transfer.recordsIn(broken as unknown as FieldsExportManifest)).toThrow(expect.objectContaining({ name: 'FieldsImportError', code: 'validation', field: 'file' }))
    }
    expect(transfer.maxRecords).toBe(10_000)
  })

  it('refuses a `recordType`, which belongs to the call', () => {
    const old = { authorization, recordType: 'page' }
    expect(() => recordFieldsTransfer(old)).toThrow(/`recordType`.*exportContent/)
  })

  it('says when this person may not read all of it', async () => {
    const some = recordFieldsTransfer({
      codeBlocks: [hero], authorization: { ...authorization, assert: (_actor, _action, { entityId }) => { if (entityId === 'bare') throw new Error('no') } },
    })
    const { file, complete } = await some.export(from.db, admin, { records: [oak, bare], revisions: false })
    expect(complete).toBe(false)
    expect(some.recordsIn(file).every(({ id }) => id === 'oak')).toBe(true)
  })

  it('brings fields, blocks and versions to the ids that they have here, and takes them back', async () => {
    const file = await read()
    expect(await transfer.preview(to.db, admin, input(file))).toMatchObject({ conflicts: [], counts: { entities: 2, revisions: 1, blockDocuments: 1 } })
    const id = await bring(input(file))
    expect(await seen('oak')).toEqual(parts.none)
    expect(await transfer.publish(to.db, admin, { id })).toMatchObject({ state: 'published' })
    expect(await seen('oak')).toEqual({
      fields: { facts: { name: 'Old oak', like: [{ entityType: 'product', id: 'new-ash' }], maker: [{ entityType: 'vendor', id: 'our-v1' }] } }, blocks,
    })
    // This one is not in the file, so it keeps its id.
    expect((await seen('ash')).fields).toEqual({ facts: { name: 'Ash', like: [{ entityType: 'product', id: 'elm' }] } })
    expect(await versions(to.db, here('oak'), 'new-version-1')).toMatchObject([{ values: { facts: { name: 'Oak' } } }])

    expect(await transfer.undo(to.db, admin, { id })).toMatchObject({ state: 'undone' })
    expect(await seen('oak')).toEqual(parts.none)
    expect(await transfer.get(to.db, admin, { id: crypto.randomUUID() })).toBeNull()
  }, 90_000)

  it('keeps or replaces what is here, also when the file has nothing for a record', async () => {
    const file = await read(), mine = { facts: { name: 'Mine' } }, names = async () => [(await seen('oak')).fields.facts?.name, (await seen('bare')).fields.facts?.name]
    for (const id of ['oak', 'bare']) await setValues(to.db, admin, here(id), mine)
    expect((await transfer.preview(to.db, admin, input(file))).conflicts).toMatchObject([{ section: 'entities', kind: 'exists' }])
    await transfer.publish(to.db, admin, { id: await bring(input(file, { onConflict: 'keep', keep: [here('oak'), here('bare')] })) })
    expect(await names()).toEqual(['Mine', 'Mine'])
    await transfer.publish(to.db, admin, { id: await bring(input(file, { onConflict: 'replace', replace: [here('oak'), here('bare')] })) })
    expect(await names()).toEqual(['Old oak', undefined])
  }, 90_000)
})
