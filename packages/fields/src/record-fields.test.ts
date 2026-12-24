import { together } from '@openprim/db/one-write'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isPermissionDeniedError, type Actor } from '@openprim/util/actor'
import { defineFieldBlock, type BlockDocument } from './blocks.js'
import { bothDatabases } from './d1-harness.js'
import { registerFieldGroups } from './groups.js'
import { pushSchema } from './migrate.js'
import { recordFields, type RecordFieldsInput } from './record-fields.js'
import { recordOptions } from './record-options.js'
import { setValues } from './record-values.js'
import { listFieldsRevisions } from './revisions.js'
import type { FieldGroup } from './schema.js'

const facts: FieldGroup = {
  key: 'facts', title: 'Facts', active: true,
  location: [[{ parameter: 'entityType', operator: 'eq', value: 'product' }]],
  fields: [
    { key: 'name', name: 'name', label: 'Name', type: 'text', settings: { maxLength: 20 } },
    { key: 'text', name: 'text', label: 'Text', type: 'richText', settings: {} },
    { key: 'rank', name: 'rank', label: 'Rank', type: 'number', readOnly: true, settings: {} },
  ],
}
/** Only for some products, so a save has to tell which kind it is. */
const delivery: FieldGroup = {
  key: 'delivery', title: 'Delivery', active: true,
  location: [[{ parameter: 'entityType', operator: 'eq', value: 'product' }, { parameter: 'subType', operator: 'neq', value: 'gift' }]],
  fields: [{ key: 'days', name: 'days', label: 'Days', type: 'text', settings: {} }],
}
const teaser: FieldGroup = {
  key: 'teaser', title: 'Teaser', active: true, location: [[{ parameter: 'surface', operator: 'eq', value: 'block' }]],
  fields: [{ key: 'heading', name: 'heading', label: 'Heading', type: 'text', settings: {} }],
}
const hero = defineFieldBlock({ key: 'hero', title: 'Hero', fieldGroupKeys: ['teaser'] })
const heroes = (...headings: string[]): BlockDocument => ({ version: 1, roots: headings.map((heading, index) => ({
  kind: 'inline', id: `hero-${index}`, type: 'hero', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'teaser', definitionRevision: 1, values: { heading } }],
})) })

const editor: Actor = { userId: 'editor', capabilities: ['fields.edit'] }, chief: Actor = { userId: 'chief', capabilities: ['fields.edit', 'fields.editReadOnly'] }
const nobody: Actor = { userId: 'nobody', capabilities: [] }
const parts = recordFields({ codeBlocks: [hero] })
/** What went wrong, as the package that saves the record sees it. */
const problemOf = async (call: () => Promise<unknown>) => {
  try {
    await call()
  } catch (error) {
    return parts.problem(error) ?? error
  }
  return 'nothing'
}
let count = 0

describe.each(await bothDatabases())('fields and blocks as one thing on %s', (_name, { db, teardown }) => {
  beforeAll(async () => {
    await pushSchema(db)
    await registerFieldGroups(db, [facts, delivery, teaser])
  })
  afterAll(() => teardown())
  const load = (record: { type: string; id: string }) => parts.read(db, editor, record)
  const start = async (given: RecordFieldsInput = { fields: { facts: { name: 'Oak' } }, blocks: heroes('Hello') }) => {
    const record = { type: 'product', id: `p${++count}` }
    await parts.save(db, editor, record, given, {})
    return { record, ...await load(record) }
  }

  it('saves fields and blocks, and reads both with one version', async () => {
    const { record, ...saved } = await start()
    expect(saved).toEqual({ fields: { facts: { name: 'Oak' } }, blocks: heroes('Hello'), version: expect.any(String) })
    await parts.save(db, editor, record, { blocks: heroes('Bye') }, { version: saved.version })
    const next = await load(record)
    expect(next).toMatchObject({ fields: { facts: { name: 'Oak' } }, blocks: heroes('Bye') })
    expect(next.version).not.toBe(saved.version)

    const { fields, blocks } = await start({})
    expect({ fields, blocks }).toEqual(parts.none)
    // An editor may change what it gets, and the next one still gets an empty one.
    expect(parts.none.blocks).not.toBe(parts.none.blocks)
  })

  it('keeps what was there under an id, and brings it back but for what this person may not change', async () => {
    const { record, version, blocks } = await start(), keepAs = crypto.randomUUID()
    await parts.save(db, chief, record, { fields: { facts: { name: 'Ash', rank: 2 } }, blocks: heroes('Bye') }, { version, keepAs })
    const changed = await load(record), change = { from: keepAs, keepAs: crypto.randomUUID(), version: changed.version, operationId: crypto.randomUUID() }
    expect(await parts.restore(db, editor, record, change)).toEqual(['facts.rank'])
    const back = await load(record)
    expect(back).toMatchObject({ fields: { facts: { name: 'Oak', rank: 2 } }, blocks })
    expect(await parts.restore(db, editor, record, { ...change, repeated: true })).toEqual(['facts.rank'])
    // The same id for another person, version or record, also when that one has something under the same `from`.
    const other = await start()
    await parts.save(db, editor, other.record, {}, { version: other.version, keepAs })
    for (const call of [
      () => parts.restore(db, chief, record, { ...change, repeated: true }), () => parts.restore(db, editor, record, { ...change, from: change.keepAs, repeated: true }),
      () => parts.restore(db, editor, record, { ...change, from: 'unknown', repeated: true }), () => parts.restore(db, editor, other.record, { ...change, repeated: true }),
      () => parts.restore(db, editor, { ...record, type: 'page' }, { ...change, repeated: true }),
    ]) expect(await problemOf(call)).toBe('other-operation')
    expect(await load(record)).toEqual(back)
    expect(await load(other.record)).toMatchObject({ version: other.version })

    expect(await parts.restore(db, chief, record, { from: change.keepAs, keepAs: crypto.randomUUID(), version: back.version })).toEqual([])
    const forward = await load(record)
    expect(forward).toMatchObject({ fields: changed.fields, blocks: changed.blocks })
    // Nothing was kept under this id.
    const nothing = { from: 'unknown', keepAs: crypto.randomUUID(), version: forward.version, operationId: crypto.randomUUID() }
    expect(await parts.restore(db, editor, record, nothing)).toEqual([])
    expect(await parts.restore(db, editor, record, { ...nothing, repeated: true })).toEqual([])
    expect(await problemOf(() => parts.restore(db, editor, record, { ...nothing, from: keepAs, repeated: true }))).toBe('other-operation')
    expect(await load(record)).toEqual(forward)
  })

  it('keeps what was there also when nothing is given, without the right to change fields', async () => {
    const { record, version } = await start(), keepAs = crypto.randomUUID()
    await parts.save(db, nobody, record, {}, { version, keepAs })
    expect((await listFieldsRevisions(db, editor, { ref: record, limit: 5, parentRevisionId: keepAs }, recordOptions())).items).toMatchObject([{ values: { facts: { name: 'Oak' } } }])
    await expect(parts.save(db, nobody, record, { fields: { facts: { name: 'Ash' } } }, { version })).rejects.toSatisfy(isPermissionDeniedError)
    await expect(parts.save(db, nobody, record, { blocks: heroes('Bye') }, { version })).rejects.toSatisfy(isPermissionDeniedError)
    await expect(parts.filled(db, nobody, record, {}, version)).rejects.toSatisfy(isPermissionDeniedError)
    await expect(parts.restore(db, nobody, record, { from: keepAs, keepAs: crypto.randomUUID(), version })).rejects.toSatisfy(isPermissionDeniedError)
    expect(await load(record)).toMatchObject({ version })
  })

  it('says that somebody else saved, whatever comes next', async () => {
    const { record, version } = await start(), keepAs = crypto.randomUUID(), fields = { facts: { name: 'Late' } }
    await setValues(db, editor, record, { facts: { name: 'Ash' } })
    const { version: now } = await load(record)
    for (const call of [
      () => parts.save(db, editor, record, {}, { version }), () => parts.save(db, editor, record, { fields }, { version }), () => parts.save(db, editor, record, { fields }, { version, keepAs }),
      () => parts.restore(db, editor, record, { from: keepAs, keepAs, version }), () => parts.filled(db, editor, record, { fields }, version),
    ]) expect(await problemOf(call)).toBe('changed')
    expect(await load(record)).toMatchObject({ fields: { facts: { name: 'Ash' } }, version: now })
    await expect(parts.save(db, editor, record, {}, { version: 'mine' })).rejects.toMatchObject({ code: 'validation', field: 'version' })
    expect(parts.problem(new Error('something else'))).toBeUndefined()
  })

  it('writes nothing for a repeated change, and refuses another one with the same id', async () => {
    const operationId = crypto.randomUUID(), fields = { facts: { name: 'Oak' } }, record = { type: 'product', id: `p${++count}` }, again = { operationId, repeated: true }
    await parts.save(db, editor, record, { fields }, { operationId })
    const saved = await load(record)
    for (const given of [{ fields }, {}, { fields: {} }]) await parts.save(db, editor, record, given, again)
    for (const given of [{ fields, blocks: heroes('Late') }, { fields: { facts: { name: 'Other' } } }]) {
      expect(await problemOf(() => parts.save(db, editor, record, given, again))).toBe('other-operation')
    }
    expect(await problemOf(() => parts.save(db, editor, record, { fields }, { repeated: true }))).toBe('other-operation')
    expect(await problemOf(() => parts.restore(db, editor, record, { ...again, from: 'v1', keepAs: 'v2', version: saved.version }))).toBe('other-operation')
    expect(await load(record)).toEqual(saved)

    // The first version of the blocks has no other id than that of the change.
    const other = { type: 'product', id: `p${++count}` }, blocks = heroes('Hello'), once = crypto.randomUUID()
    await parts.save(db, editor, other, { blocks }, { operationId: once })
    const first = await load(other)
    await parts.save(db, editor, other, { blocks }, { operationId: once, repeated: true })
    expect(await load(other)).toEqual(first)
  })

  it('names the first of the given parts that has something in it', async () => {
    const { record, version } = await start()
    const filled = (given: RecordFieldsInput) => parts.filled(db, editor, record, given, version)
    expect(await filled({ fields: { facts: { rank: 1, name: 'Mine' } } })).toBe('facts.name')
    expect(await filled({ fields: { facts: { rank: 1 } }, blocks: heroes('Mine') })).toBe('blocks')
    expect(await filled({ fields: { facts: { rank: 1 } } })).toBeUndefined()
    const empty = await start({})
    expect(await parts.filled(db, editor, empty.record, { fields: { facts: { name: 'Mine' } }, blocks: heroes('Mine') }, empty.version)).toBeUndefined()
  })

  it('is saved together with something else, or not at all', async () => {
    const { record, ...before } = await start(), other = await start({})
    const both = (name: string) => together(db, async (client) => {
      await parts.save(client, editor, record, { fields: { facts: { name: 'Ash' } }, blocks: heroes('Bye') }, { version: before.version, keepAs: crypto.randomUUID() })
      await parts.save(client, editor, other.record, { fields: { facts: { name } } }, { version: other.version })
    })
    await expect(both('far too long for this field')).rejects.toThrow()
    expect(await load(record)).toEqual(before)
    await both('Elm')
    expect([(await load(record)).fields, (await load(other.record)).fields]).toEqual([{ facts: { name: 'Ash' } }, { facts: { name: 'Elm' } }])
  })

  it('takes the options of setValues and saveBlocks, and what else is true for the record', async () => {
    const record = { type: 'product', id: `p${++count}` }, text = '<p>Hello</p><script>x</script>'
    await expect(parts.save(db, editor, record, { fields: { facts: { text } } }, {})).rejects.toThrow()
    const cleaning = recordFields({ sanitize: (html) => html.replace(/<script>.*<\/script>/, '') })
    await cleaning.save(db, editor, record, { fields: { facts: { text } } }, {})
    expect(await load(record)).toMatchObject({ fields: { facts: { text: '<p>Hello</p>' } } })
    // This block is only in the code of the app.
    await expect(cleaning.save(db, editor, record, { blocks: heroes('Hello') }, {})).rejects.toThrow()
    const other = { type: 'product', id: `p${++count}` }, fields = { delivery: { days: 'Two' } }
    await expect(parts.save(db, editor, other, { fields }, {})).rejects.toThrow(/tell in "where" .* subType/)
    await expect(parts.save(db, editor, other, { fields }, { where: { subType: 'gift' } })).rejects.toThrow('not for this record')
    await parts.save(db, editor, other, { fields }, { where: { subType: 'book' } })
    expect(await load(other)).toMatchObject({ fields })
  })
})
