import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  DEFAULT_BLOCK_POLICY, defineFieldBlock, isFieldValidationError, pushSchema as pushFields, recordFields, registerFieldGroups, setValues,
  type BlockDocument, type FieldGroup, type FieldsDb,
} from '@openprim/fields'
import { createTerm, deleteTerm, type TaxonomyDb } from '@openprim/taxonomy'
import { isPermissionDeniedError, system, type Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import { listRevisions, restoreRevision, setEntryPassword, updateEntry } from './entries.js'
import type { ContentPasswordAdapter } from './model.js'
import { registerContentTypes } from './register.js'
import { pushSchema } from './tables.js'
import { loadEntry, restoreEntryVersion, saveEntry } from './with-fields.js'

const about: FieldGroup = {
  key: 'about', title: 'About', active: true,
  location: [[{ parameter: 'entityType', operator: 'eq', value: 'content' }, { parameter: 'subType', operator: 'in', value: ['article', 'note'] }]],
  fields: [
    { key: 'lead', name: 'lead', label: 'Lead', type: 'text', settings: { maxLength: 20 } },
    { key: 'place', name: 'place', label: 'Place', type: 'text', settings: {} },
    { key: 'rank', name: 'rank', label: 'Rank', type: 'number', readOnly: true, settings: {} },
    { key: 'stops', name: 'stops', label: 'Stops', type: 'repeater', settings: { fields: [{ key: 'name', name: 'name', label: 'Name', type: 'text', settings: {} }] } },
  ],
}
const teaser: FieldGroup = {
  key: 'teaser', title: 'Teaser', active: true, location: [[{ parameter: 'surface', operator: 'eq', value: 'block' }]],
  fields: [
    { key: 'heading', name: 'heading', label: 'Heading', type: 'text', required: true, settings: { maxLength: 40 } },
    { key: 'rating', name: 'rating', label: 'Rating', type: 'number', readOnly: true, settings: {} },
  ],
}
const hero = defineFieldBlock({ key: 'hero', title: 'Hero', fieldGroupKeys: ['teaser'], supports: { innerBlocks: true } })
const heroes = (...headings: string[]): BlockDocument => ({ version: 1, roots: headings.map((heading, index) => ({
  kind: 'inline', id: `hero-${index}`, type: 'hero', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'teaser', definitionRevision: 1, values: { heading } }],
})) })

const rights = ['article', 'note'].flatMap((type) => ['create', 'read', 'editOwn', 'manageTerms'].map((name) => `${type}.${name}`))
const writer = { userId: 'writer', capabilities: [...rights, 'fields.edit'] } satisfies Actor
const onlyText: Actor = { userId: 'writer', capabilities: rights }
const customer: Actor = { userId: 'customer', capabilities: ['fields.edit'] }
const sanitize = (html: string) => html
const options = { sanitize, fields: recordFields({ sanitize, codeBlocks: [hero] }) }
const denied = { name: 'ContentLifecycleError', code: 'access-denied' }, stale = { name: 'ContentLifecycleError', code: 'stale-version' }
const passwords: ContentPasswordAdapter = {
  hash: async (password) => ({ credential: `hashed ${password}`, version: 'v1' }), verify: async () => true, issueProof: async () => 'proof', verifyProof: async () => true,
}
let count = 0

describe.each(await bothDatabases())('an entry with its fields on %s', (_database, { db, other, stop }) => {
  const fields = db as unknown as FieldsDb
  beforeAll(async () => {
    await pushSchema(db)
    await pushFields(fields)
    await registerContentTypes(db, [{ key: 'article', name: 'Article', public: true, taxonomies: ['topic'] }, { key: 'note', name: 'Note', public: true, supports: ['editor'] }])
    await registerFieldGroups(fields, [about, teaser])
  })
  afterAll(() => stop())
  const start = (more: object = {}) => saveEntry(db, writer, null,
    { type: 'article', slug: `entry-${++count}`, title: 'One', body: '', fields: { about: { lead: 'First', place: 'Rome' } }, blocks: heroes('Hello'), ...more }, options)
  const versions = async (id: string) => (await listRevisions(db, writer, id)).items

  it('saves a new entry, and loads what it saved', async () => {
    const saved = await start()
    expect(saved).toMatchObject({ entry: { title: 'One', status: 'draft' }, fields: { about: { lead: 'First', place: 'Rome' } }, blocks: heroes('Hello') })
    expect(await loadEntry(db, writer, saved.entry.id, options)).toEqual(saved)
    expect(await versions(saved.entry.id)).toEqual([])

    const bare = await start({ fields: undefined, blocks: undefined })
    expect(bare).toMatchObject({ fields: {}, blocks: { version: 1, roots: [] } })
    expect(await saveEntry(db, writer, bare.entry.id, { fields: { about: { lead: 'Late' } }, blocks: heroes('Late') }, { ...options, version: bare.version }))
      .toMatchObject({ fields: { about: { lead: 'Late' } }, blocks: heroes('Late') })
  })

  it('saves everything or nothing', async () => {
    const { entry: { id }, ...before } = await start(), tooLong = 'x'.repeat(41)
    const change = (more: object, actor: Actor = writer, settings: object = {}) =>
      saveEntry(db, actor, id, { title: 'Two', fields: { about: { lead: 'Second' } }, blocks: heroes('Bye'), ...more }, { ...options, version: before.version, ...settings })
    await expect(change({ fields: { about: { lead: 'far too long for this field' } } })).rejects.toSatisfy(isFieldValidationError)
    await expect(change({ blocks: heroes(tooLong) })).rejects.toSatisfy(isFieldValidationError)
    await expect(change({ blocks: heroes('Hello', '') })).rejects.toMatchObject({ code: 'validation', field: 'roots.1.fieldGroups.teaser.heading' })
    await expect(change({}, writer, { onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] })).rejects.toThrow()
    await expect(change({}, onlyText)).rejects.toSatisfy(isPermissionDeniedError)
    await expect(change({}, customer)).rejects.toMatchObject(denied)
    expect(await loadEntry(db, writer, id, options)).toMatchObject({ entry: { title: 'One' }, ...before })
    expect(await versions(id)).toEqual([])
    const slug = `entry-${count + 1}`
    await expect(start({ blocks: heroes(tooLong) })).rejects.toSatisfy(isFieldValidationError)
    expect((await start({ slug })).entry.slug).toBe(slug)
  })

  it('takes an entry with many blocks, and with blocks in blocks', async () => {
    type Block = BlockDocument['roots'][number]
    const allowing = { ...options, fields: recordFields({ sanitize, codeBlocks: [hero], blockPolicy: { ...DEFAULT_BLOCK_POLICY, maxChildren: 400, maxDepth: 40 } }) }
    const nested = (depth: number): Block => ({ ...heroes('Inside').roots[0]!, id: `inside-${depth}`, ...(depth > 0 ? { children: [nested(depth - 1)] } : {}) } as Block)
    const blocks: BlockDocument = { version: 1, roots: [...heroes(...Array.from({ length: 60 }, (_, index) => `Hello ${index}`)).roots, nested(15)] }
    const first = await start({ blocks }), { id } = first.entry
    expect(first.blocks).toEqual(blocks)
    const second = await saveEntry(db, writer, id, { blocks: heroes('Few') }, { ...options, version: first.version })
    const [old] = await versions(id)
    const back = await restoreEntryVersion(db, writer, id, old!.id, { ...options, version: second.version })
    expect(back.blocks).toEqual(blocks)

    // More than the default allows, with a policy of the app.
    const more: BlockDocument = { version: 1, roots: [...heroes(...Array.from({ length: 300 }, (_, index) => `Hello ${index}`)).roots, nested(35)] }
    await expect(saveEntry(db, writer, id, { blocks: more }, { ...options, version: back.version })).rejects.toMatchObject({ code: 'validation' })
    const large = await saveEntry(db, writer, id, { blocks: more }, { ...allowing, version: back.version })
    expect(large.blocks).toEqual(more)
    expect(await loadEntry(db, writer, id, options)).toEqual(large)
    const small = await saveEntry(db, writer, id, { title: 'Two', blocks: heroes('Few') }, { ...options, version: large.version }), [kept] = await versions(id)
    expect((await restoreEntryVersion(db, writer, id, kept!.id, { ...options, version: small.version })).blocks).toEqual(more)
  })

  it('tells what somebody else saved in the meantime', async () => {
    const { entry: { id }, version } = await start()
    const change = (title: string, seen: string, client = db) => saveEntry(client, writer, id, { title, fields: { about: { lead: title } } }, { ...options, version: seen })
    const both = await Promise.allSettled([change('Left', version), change('Right', version, other)])
    expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(both.find(({ status }) => status === 'rejected')).toMatchObject({ reason: stale })
    const now = (await loadEntry(db, writer, id, options))!
    expect(now.fields).toEqual({ about: { lead: now.entry.title, place: 'Rome' } })
    expect(await versions(id)).toHaveLength(1)

    await setValues(fields, writer, { type: 'content', id }, { about: { place: 'Oslo' } }, { where: { subType: 'article' } })
    await expect(change('Third', now.version)).rejects.toMatchObject(stale)
    await expect(change('Third', 'something else')).rejects.toMatchObject({ code: 'validation', field: 'version' })
    expect((await loadEntry(db, writer, id, options))!).toMatchObject({ entry: { title: now.entry.title }, fields: { about: { place: 'Oslo' } } })

    const later = (await loadEntry(db, writer, id, options))!
    const onlyBlocks = await Promise.allSettled([db, other].map((client, index) => saveEntry(client, writer, id, { blocks: heroes(`Block ${index}`) }, { ...options, version: later.version })))
    expect(onlyBlocks.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(onlyBlocks.find(({ status }) => status === 'rejected')).toMatchObject({ reason: stale })
  })

  it('goes back to a version, and forward again', async () => {
    const first = await start(), { id } = first.entry
    const second = await saveEntry(db, writer, id, { title: 'Two', fields: { about: { lead: 'Second', place: null } }, blocks: heroes('Bye', 'Now') }, { ...options, version: first.version })
    const [old, ...others] = await versions(id)
    expect(others).toEqual([])

    const back = await restoreEntryVersion(db, writer, id, old!.id, { ...options, version: second.version })
    expect([back.entry.title, back.fields, back.blocks]).toEqual(['One', first.fields, first.blocks])
    const kept = (await versions(id)).find((version) => version.id !== old!.id)!
    const forward = await restoreEntryVersion(db, writer, id, kept.id, { ...options, version: back.version })
    expect([forward.entry.title, forward.fields, forward.blocks]).toEqual(['Two', second.fields, second.blocks])
    await expect(restoreEntryVersion(db, writer, id, old!.id, { ...options, version: back.version })).rejects.toMatchObject(stale)
    await expect(restoreEntryVersion(db, onlyText, id, old!.id, { ...options, version: forward.version })).rejects.toSatisfy(isPermissionDeniedError)
    expect(await loadEntry(db, writer, id, options)).toEqual(forward)
  })

  it('changes a read-only field only for somebody with that right, also in blocks and when going back', async () => {
    const { entry: { id }, version } = await start(), chief = { ...writer, capabilities: [...writer.capabilities, 'fields.editReadOnly'] }
    const [block] = heroes('Hello').roots as unknown as [{ fieldGroups: [{ values: object }] }]
    const rated = { version: 1, roots: [{ ...block, fieldGroups: [{ ...block.fieldGroups[0], values: { heading: 'Hello', rating: 5 } }] }] } as unknown as BlockDocument
    await expect(saveEntry(db, writer, id, { fields: { about: { rank: 1 } } }, { ...options, version })).rejects.toMatchObject({ field: 'about.rank' })
    await expect(saveEntry(db, writer, id, { blocks: rated }, { ...options, version })).rejects.toMatchObject({ field: 'roots.0.fieldGroups.teaser.rating' })
    await expect(start({ blocks: rated })).rejects.toMatchObject({ field: 'roots.0.fieldGroups.teaser.rating' })

    const ranked = await saveEntry(db, chief, id, { fields: { about: { lead: 'Second', rank: 1 } } }, { ...options, version }), [old] = await versions(id)
    const back = await restoreEntryVersion(db, writer, id, old!.id, { ...options, version: ranked.version })
    expect(back).toMatchObject({ fields: { about: { lead: 'First', place: 'Rome', rank: 1 } }, kept: ['about.rank'] })
    const kept = (await versions(id)).find((each) => each.id !== old!.id)!
    const { version: last } = await saveEntry(db, chief, id, { fields: { about: { rank: 2 } }, blocks: rated }, { ...options, version: back.version })
    const again = { ...options, version: last, operationId: crypto.randomUUID() }, restored = await restoreEntryVersion(db, writer, id, kept.id, again)
    expect(restored).toMatchObject({ fields: { about: { lead: 'Second', place: 'Rome', rank: 2 } }, blocks: rated, kept: ['about.rank', 'roots.0.fieldGroups.teaser.rating'] })
    expect(await restoreEntryVersion(db, writer, id, kept.id, again)).toEqual(restored)
    const all = await restoreEntryVersion(db, chief, id, kept.id, { ...options, version: restored.version })
    expect(all).toMatchObject({ fields: ranked.fields, blocks: heroes('Hello') })
    expect(all.kept).toBeUndefined()
  })

  it('needs manageTerms to go back, because a version has the categories and tags', async () => {
    const first = await start(), { id } = first.entry
    const second = await saveEntry(db, writer, id, { title: 'Two' }, { ...options, version: first.version })
    const [old] = await versions(id), without = { ...writer, capabilities: writer.capabilities.filter((right) => right !== 'article.manageTerms') }
    await expect(restoreEntryVersion(db, without, id, old!.id, { ...options, version: second.version })).rejects.toMatchObject(denied)
    expect(await loadEntry(db, writer, id, options)).toEqual(second)
  })

  it('goes back to a version without the categories and tags that were deleted since', async () => {
    const terms = db as unknown as TaxonomyDb, make = (slug: string) => createTerm(terms, system, { taxonomy: 'topic', slug, name: slug })
    const kept = await make('kept'), gone = await make('gone'), first = await start({ termIds: [kept.id, gone.id] }), { id } = first.entry
    const second = await saveEntry(db, writer, id, { termIds: [], fields: { about: { lead: 'Second' } } }, { ...options, version: first.version })
    await deleteTerm(terms, system, gone.id)
    const [old] = await versions(id)
    expect(await restoreEntryVersion(db, writer, id, old!.id, { ...options, version: second.version })).toMatchObject({ entry: { terms: [kept] }, fields: { about: { lead: 'First' } } })
  })

  it('leaves the fields alone when a version has none', async () => {
    const { entry: { id, updatedAt } } = await start()
    await updateEntry(db, writer, id, { title: 'Two' }, { ...options, version: updatedAt })
    const [old] = await versions(id), { version } = (await loadEntry(db, writer, id, options))!
    expect(await restoreEntryVersion(db, writer, id, old!.id, { ...options, version }))
      .toMatchObject({ entry: { title: 'One' }, fields: { about: { lead: 'First', place: 'Rome' } }, blocks: heroes('Hello') })
  })

  it('makes a version when only fields change, and none for a type without versions', async () => {
    const { entry, version } = await start()
    const next = await saveEntry(db, onlyText, entry.id, { title: 'Two' }, { ...options, version })
    const last = await saveEntry(db, writer, entry.id, { fields: { about: { lead: 'Second' } } }, { ...options, version: next.version })
    expect(last.entry.updatedAt.getTime()).toBeGreaterThan(next.entry.updatedAt.getTime())
    expect((await versions(entry.id)).map(({ title }) => title).sort()).toEqual(['One', 'Two'])

    const note = await start({ type: 'note', title: '' })
    const changed = await saveEntry(db, writer, note.entry.id, { fields: { about: { lead: 'Second' } } }, { ...options, version: note.version })
    expect(changed.fields).toEqual({ about: { lead: 'Second', place: 'Rome' } })
    await setValues(fields, writer, { type: 'content', id: note.entry.id }, { about: { place: 'Oslo' } }, { where: { subType: 'note' } })
    await expect(saveEntry(db, writer, note.entry.id, { body: 'Late' }, { ...options, version: changed.version })).rejects.toMatchObject(stale)
    expect((await db.execute(sql`SELECT id FROM field_revisions WHERE entity_id = ${note.entry.id}`))).toHaveLength(0)
  })

  it('does nothing the second time', async () => {
    const operationId = crypto.randomUUID(), input = { type: 'article', slug: `entry-${++count}`, title: 'One', body: '', fields: { about: { lead: 'First' } }, blocks: heroes('Hello') }
    const first = await saveEntry(db, writer, null, input, { ...options, operationId }), { id } = first.entry
    expect(await saveEntry(db, writer, null, input, { ...options, operationId })).toEqual(first)

    for (const change of [{ title: 'Two', fields: { about: { lead: 'Second' } }, blocks: heroes('Bye') }, { fields: { about: { lead: 'Third' } } }]) {
      const { version } = (await loadEntry(db, writer, id, options))!, before = await versions(id), again = { ...options, version, operationId: crypto.randomUUID() }
      const saved = await saveEntry(db, writer, id, change, again)
      expect(await saveEntry(db, writer, id, change, again)).toEqual(saved)
      expect(await versions(id)).toHaveLength(before.length + 1)
      await expect(saveEntry(db, writer, id, { ...change, fields: { about: { lead: 'Other' } } }, again)).rejects.toMatchObject({ code: 'operation-conflict' })
      await expect(saveEntry(db, customer, id, change, again)).rejects.toMatchObject(denied)
      const another = await start()
      await expect(saveEntry(db, writer, another.entry.id, change, { ...again, version: another.version })).rejects.toMatchObject({ code: 'operation-conflict' })
      expect(await loadEntry(db, writer, id, options)).toEqual(saved)
    }
    const empty = await start({ fields: undefined, blocks: undefined }), once = { ...options, version: empty.version, operationId: crypto.randomUUID() }
    const change = { title: 'Two', fields: {}, blocks: heroes('Bye') }, saved = await saveEntry(db, writer, empty.entry.id, change, once)
    expect(await saveEntry(db, writer, empty.entry.id, change, once)).toEqual(saved)

    // The same id with a part that was not in it the first time is another change.
    const reused = { code: 'operation-conflict' }, titled = await start(), title = { ...options, version: titled.version, operationId: crypto.randomUUID() }
    const renamed = await saveEntry(db, writer, titled.entry.id, { title: 'Two' }, title)
    for (const more of [{ title: 'Two', blocks: heroes('Late') }, { title: 'Two', fields: { about: { lead: 'Late' } } }, { fields: { about: { lead: 'Late' } } }]) {
      await expect(saveEntry(db, writer, titled.entry.id, more, { ...title, version: renamed.version })).rejects.toMatchObject(reused)
      await expect(saveEntry(db, writer, titled.entry.id, more, title)).rejects.toMatchObject(reused)
    }
    expect(await loadEntry(db, writer, titled.entry.id, options)).toEqual(renamed)
    const bare = { type: 'article', slug: `entry-${++count}`, title: 'One', body: '' }, making = { ...options, operationId: crypto.randomUUID() }
    const made = await saveEntry(db, writer, null, bare, making)
    await expect(saveEntry(db, writer, null, { ...bare, fields: { about: { lead: 'Late' } } }, making)).rejects.toMatchObject(reused)
    await expect(saveEntry(db, writer, null, { ...bare, blocks: heroes('Late') }, making)).rejects.toMatchObject(reused)
    expect(await loadEntry(db, writer, made.entry.id, options)).toEqual(made)

    const { version } = (await loadEntry(db, writer, id, options))!, [last] = await versions(id), again = { ...options, version, operationId: crypto.randomUUID() }
    const back = await restoreEntryVersion(db, writer, id, last!.id, again)
    expect(await restoreEntryVersion(db, writer, id, last!.id, again)).toEqual(back)

    // Only the entry went back with this id, so its fields and blocks still have to.
    const plain = { ...options, operationId: crypto.randomUUID() }, onlyEntry = await restoreRevision(db, writer, id, last!.id, { ...plain, version: back.entry.updatedAt })
    await expect(restoreEntryVersion(db, writer, id, last!.id, { ...plain, version: back.version })).rejects.toMatchObject(reused)
    expect(await loadEntry(db, writer, id, options)).toMatchObject({ entry: { updatedAt: onlyEntry.updatedAt }, fields: back.fields, blocks: back.blocks })
  })

  it('refuses the id of going back to one version for another one with the same text', async () => {
    const first = await start(), { id } = first.entry
    const second = await saveEntry(db, writer, id, { fields: { about: { lead: 'Second' } } }, { ...options, version: first.version })
    const third = await saveEntry(db, writer, id, { fields: { about: { lead: 'Third' } } }, { ...options, version: second.version })
    const [one, two] = await versions(id), once = { ...options, version: third.version, operationId: crypto.randomUUID() }
    const back = await restoreEntryVersion(db, writer, id, one!.id, once)
    expect(await restoreEntryVersion(db, writer, id, one!.id, once)).toEqual(back)
    await expect(restoreEntryVersion(db, writer, id, two!.id, once)).rejects.toMatchObject({ code: 'operation-conflict' })
    expect(await loadEntry(db, writer, id, options)).toEqual(back)
  })

  it('gives nothing to somebody who may not edit it', async () => {
    const { entry: { id } } = await start()
    expect(await loadEntry(db, customer, id, options)).toBeNull()
    expect(await loadEntry(db, { userId: 'reader', capabilities: ['article.read'] }, id, options)).toBeNull()
    expect(await loadEntry(db, writer, crypto.randomUUID(), options)).toBeNull()
  })

  it('shows the text behind a password only to who may read it', async () => {
    const stops = [{ rowId: 'first', values: { name: 'Rome' } }]
    const { entry: { id } } = await start({ body: 'Secret', fields: { about: { lead: 'First', stops } } }), hidden = { fields: {}, blocks: { version: 1, roots: [] }, textHidden: true }
    await setEntryPassword(db, writer, id, 'open', { passwords })
    const seen = (await loadEntry(db, writer, id, options))!
    expect(seen).toMatchObject({ entry: { title: 'One', body: '' }, ...hidden })
    expect(await saveEntry(db, writer, id, { title: 'Two' }, { ...options, version: seen.version })).toMatchObject({ entry: { title: 'Two', body: '' }, ...hidden })
    const onlyFields = { ...options, version: (await loadEntry(db, writer, id, options))!.version, operationId: crypto.randomUUID() }
    for (const _time of ['first', 'second']) {
      expect(await saveEntry(db, writer, id, { fields: { about: { place: 'Oslo' } } }, onlyFields)).toMatchObject({ entry: { title: 'Two', body: '' }, ...hidden })
    }
    const empty = (await loadEntry(db, writer, id, options))!, back = { ...options, version: empty.version }
    for (const [field, change] of [
      ['blocks', { title: 'Three', body: empty.entry.body, fields: empty.fields, blocks: empty.blocks }], ['blocks', { blocks: heroes('Mine') }], ['body', { fields: empty.fields, body: '' }],
      ['about.stops', { fields: { about: { stops: [] } } }], ['about.stops', { fields: { about: { stops: [{ rowId: 'mine', values: { name: 'Oslo' } }] } } }],
      ['about.place', { fields: { about: { place: 'Bergen' } } }], ['about.lead', { title: 'Three', fields: { about: { lead: null } } }],
    ] as const) await expect(saveEntry(db, writer, id, change, back), field).rejects.toMatchObject({ code: 'text-hidden', field })
    for (const body of ['', 'Mine']) await expect(updateEntry(db, writer, id, { title: 'Three', body }, options)).rejects.toMatchObject({ code: 'text-hidden', field: 'body' })
    await expect(updateEntry(db, { userId: 'reader', capabilities: ['article.read'] }, id, { body: '' }, options)).rejects.toMatchObject(denied)
    const reader = { ...writer, capabilities: [...writer.capabilities, 'article.readProtected'] }
    const all = (await loadEntry(db, reader, id, options))!
    expect(all).toMatchObject({ entry: { title: 'Two', body: 'Secret' }, fields: { about: { lead: 'First', place: 'Oslo', stops } }, blocks: heroes('Hello') })
    expect(all).not.toHaveProperty('textHidden')

    const [kept] = (await versions(id)).slice(-1)
    expect(await restoreEntryVersion(db, writer, id, kept!.id, { ...options, version: all.version })).toMatchObject({ entry: { title: 'One', body: '' }, ...hidden })
    expect(await loadEntry(db, reader, id, options)).toMatchObject({ entry: { title: 'One', body: 'Secret' }, blocks: heroes('Hello') })
    expect((await loadEntry(db, reader, id, options))!.fields).toEqual({ about: { lead: 'First', stops } })
  })

  it('lets somebody who may not read the text fill in what is empty', async () => {
    const { entry: { id } } = await start({ fields: undefined, blocks: undefined })
    await setEntryPassword(db, writer, id, 'open', { passwords })
    const mine = { body: 'Mine', fields: { about: { stops: [{ rowId: 'mine', values: { name: 'Oslo' } }] } }, blocks: heroes('Mine') }
    const once = { ...options, version: (await loadEntry(db, writer, id, options))!.version, operationId: crypto.randomUUID() }
    const saved = await saveEntry(db, writer, id, mine, once)
    expect(saved).toMatchObject({ entry: { body: '' }, fields: {}, textHidden: true })
    expect(await saveEntry(db, writer, id, mine, once)).toEqual(saved)
    await expect(saveEntry(db, writer, id, mine, { ...options, version: saved.version })).rejects.toMatchObject({ code: 'text-hidden' })
    const reader = { ...writer, capabilities: [...writer.capabilities, 'article.readProtected'] }
    expect(await loadEntry(db, reader, id, options)).toMatchObject({ entry: { body: 'Mine' }, fields: mine.fields, blocks: mine.blocks })
  })
})
