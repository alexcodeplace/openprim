// @vitest-environment node
import { createD1Client } from '@openprim/db/sqlite/d1'
import {
  defineFieldBlock, fieldsSchema, pushSchema, registerFieldGroups, type BlockDocument, type FieldGroup, type FieldsDb, type FieldsDefinitionOptions,
} from '@openprim/fields'
import { handleFields, type HandleFieldsOptions } from '@openprim/fields/http'
import { can } from '@openprim/util/actor'
import { startD1 } from '@tooling/vitest-config/d1'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { httpFields } from './http.js'

const SITE = 'https://app.example.com', chair = { type: 'product', id: 'chair' }
const authorization: FieldsDefinitionOptions['authorization'] = {
  assert: (actor) => { if (!can(actor, 'fields.define')) throw new Error('not allowed') },
  assertDefinitionMigration: () => ({ policyVersion: 'v1' }),
}
const care: FieldGroup = {
  key: 'care', title: 'Care', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'product' }]],
  fields: [{ key: 'wash', name: 'wash', label: 'Washing', type: 'text', settings: {} }],
}
const site = { key: 'site', title: 'Site', readCapability: 'site.read', writeCapability: 'site.write', manageCapability: 'site.manage' }
const hero = (heading: string, revision = 1): BlockDocument => ({ version: 1, roots: [
  { kind: 'inline', id: 'b1', type: 'hero', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'heading', definitionRevision: revision, values: { wash: heading } }] },
] })
let db: FieldsDb, stop: () => Promise<void>
let user: { userId: string; capabilities: string[] } | null, more: Partial<HandleFieldsOptions>

beforeAll(async () => {
  const started = await startD1()
  stop = started.stop
  db = createD1Client(started.binding as Parameters<typeof createD1Client>[0], { schema: fieldsSchema })
  await pushSchema(db)
  await registerFieldGroups(db, [
    { key: 'specs', label: 'Specifications', location: { entityType: 'product' }, fields: [{ key: 'weight', label: 'Weight', type: 'number', min: 0 }] },
    { ...care, key: 'heading', title: 'Heading', location: [[{ parameter: 'surface', operator: 'eq', value: 'block' }]] },
    { ...care, key: 'about', title: 'About', location: [[{ parameter: 'optionsPage', operator: 'eq', value: 'site' }]] },
    { ...care, key: 'sofas', title: 'Sofas', location: [[{ parameter: 'subType', operator: 'eq', value: 'sofa' }]] },
    // `where` does not tell the status, so nobody could save this one.
    { ...care, key: 'unsold', title: 'Unsold', location: [[{ parameter: 'entityType', operator: 'eq', value: 'product' }, { parameter: 'status', operator: 'neq', value: 'sold' }]] },
    { ...care, key: 'chairs', title: 'Chairs', location: [[{ parameter: 'subType', operator: 'eq', value: 'chair' }]] },
  ])
}, 120_000)
afterAll(() => stop?.())
beforeEach(() => {
  user = { userId: 'eve', capabilities: ['fields.edit', 'fields.define', 'site.read', 'site.write', 'site.manage'] }
  more = { definitions: { authorization } }
  // A browser adds the address of the page to a relative one, and its origin to a change.
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (init.method === 'POST') headers.set('origin', SITE)
    return handleFields(new Request(new URL(url, SITE), { ...init, headers }), {
      db, origin: SITE, actor: () => user, mayEdit: ({ id }) => id !== 'locked', where: () => ({ subType: 'chair' }),
      codeBlocks: [defineFieldBlock({ key: 'hero', title: 'Hero', fieldGroupKeys: ['heading'] })], ...more,
    })
  })
})
afterEach(() => vi.unstubAllGlobals())
const client = httpFields('/api/admin/fields')

it('show the fields of a record and save them', async () => {
  const before = await client.getValues(chair)
  expect([before.groups.map(({ key }) => key).sort(), before.values]).toEqual([['chairs', 'specs'], {}])
  const saved = await client.setValues(chair, { specs: { weight: 1200 }, chairs: { wash: 'By hand' } }, { version: before.version })
  expect(saved.values).toMatchObject({ specs: { weight: 1200 }, chairs: { wash: 'By hand' } })
  expect(await client.getValues(chair)).toMatchObject({ values: saved.values, version: saved.version })
  await expect(client.setValues(chair, { specs: { weight: 1 } }, { version: before.version })).rejects.toMatchObject({ code: 'FIELD_VALUES_CHANGED', status: 409 })
})

it('say which value was wrong, and keep to the groups and records of this person', async () => {
  await expect(client.setValues(chair, { specs: { weight: -1 } })).rejects.toMatchObject({ code: 'FIELD_VALIDATION', status: 422, fields: [{ field: 'specs.weight' }] })
  await expect(client.setValues(chair, { sofas: { wash: 'x' } })).rejects.toMatchObject({ code: 'FIELD_VALIDATION', fields: [{ field: 'sofas' }] })
  await expect(client.setValues(chair, { specs: null } as never)).rejects.toMatchObject({ code: 'INVALID_INPUT', fields: [{ field: 'values.specs' }] })
  const locked = { type: 'product', id: 'locked' }
  const options = { type: 'options', id: 'site' } // has calls of its own
  for (const ask of [() => client.getValues(locked), () => client.setValues(locked, {}), () => client.getBlocks(locked), () => client.listRevisions(locked), () => client.getValues(options)]) await expect(ask()).rejects.toMatchObject({ code: 'FIELDS_RECORD_NOT_FOUND', status: 404 })
  user = { userId: 'bob', capabilities: [] }
  await expect(client.getValues(chair)).rejects.toMatchObject({ code: 'PERMISSION_DENIED', status: 403 })
})

it('define a group and change it', async () => {
  expect(await client.createGroup(care)).toMatchObject({ key: 'care', version: 1, origin: 'db' })
  const strategy = { kind: 'reject' } as const
  const { token } = await client.previewGroupChange({ key: 'care', expectedVersion: 1, patch: { title: 'Cleaning' }, strategy })
  expect(await client.applyGroupChange({ key: 'care', impactToken: token, strategy })).toMatchObject({ title: 'Cleaning', version: 2 })
  expect((await client.listGroups()).find(({ key }) => key === 'care')).toMatchObject({ title: 'Cleaning' })
  for (const [expectedVersion, description] of [[2, 'How to wash it'], [3, undefined]] as const) {
    const preview = await client.previewGroupChange({ key: 'care', expectedVersion, patch: { description }, strategy })
    expect((await client.applyGroupChange({ key: 'care', impactToken: preview.token, strategy }))?.description).toBe(description)
  }
  await expect(client.previewGroupChange({ key: 'care', expectedVersion: 2, patch: {}, strategy: { kind: 'guess' } as never })).rejects.toMatchObject({ code: 'INVALID_INPUT', fields: [{ field: 'strategy.kind' }] })
  await expect(client.createGroup({ ...care, key: 'Not a key' })).rejects.toMatchObject({ code: 'FIELDS_INVALID', status: 422 })

  user = { userId: 'bob', capabilities: ['fields.edit'] }
  expect(await client.listGroups()).toEqual([])
  await expect(client.createGroup({ ...care, key: 'other' })).rejects.toMatchObject({ code: 'FIELDS_FORBIDDEN', status: 403 })
  more = {}
  await expect(client.listGroups()).rejects.toMatchObject({ code: 'NOT_OFFERED', status: 404 })
})

it('edit the blocks of a record, also those of an older definition', async () => {
  const page = { type: 'product', id: 'with blocks' }
  const empty = await client.getBlocks(page)
  expect(empty).toMatchObject({ document: { version: 1, roots: [] }, blocks: [{ block: { key: 'hero' }, revision: 1 }], groups: [{ group: { key: 'heading' }, revision: 1 }] })
  const saved = await client.setBlocks(page, hero('Hello'), { version: empty.version })
  expect(saved.document).toEqual(hero('Hello'))
  await expect(client.setBlocks(page, hero('Too late'), { version: empty.version })).rejects.toMatchObject({ code: 'FIELDS_CHANGED', status: 409 })
  await expect(client.setBlocks(page, { version: 1, roots: [{ ...hero('x').roots[0]!, type: 'nothing' } as never] }, { version: saved.version })).rejects.toMatchObject({ code: 'FIELDS_INVALID', status: 422 })
  await expect(client.setBlocks(page, hero('Never made', 9), { version: saved.version })).rejects.toMatchObject({ code: 'FIELDS_INVALID', status: 422 })

  await registerFieldGroups(db, [{ ...care, key: 'heading', title: 'A new title', location: [[{ parameter: 'surface', operator: 'eq', value: 'block' }]] }])
  expect((await client.getBlocks(page)).groups).toMatchObject([
    { group: { title: 'A new title' }, revision: 2 }, { group: { title: 'Heading' }, revision: 1, insertable: false },
  ])
  const both = await client.setBlocks(page, { version: 1, roots: [...saved.document.roots, { ...hero('New', 2).roots[0]!, id: 'b2' }] }, { version: saved.version })
  expect(await client.getBlocks(page)).toMatchObject({ document: both.document, groups: [{ revision: 2 }, { revision: 1, insertable: false }] })
  await client.removeBlocks(page, { version: both.version })
  expect((await client.getBlocks(page)).document.roots).toEqual([])
})

it('keep what a record was, compare it and bring it back', async () => {
  const table = { type: 'product', id: 'table' }
  const first = await client.setValues(table, { specs: { weight: 1 } })
  const kept = await client.saveRevision(table, { version: first.version })
  expect(kept.createdAt).toBeInstanceOf(Date)
  const second = await client.setValues(table, { specs: { weight: 2 } })
  const other = await client.saveRevision(table, { version: second.version })
  expect((await client.diffRevisions(table, kept.id, other.id)).valuePaths).toMatchObject([{ kind: 'changed' }])

  const { items, nextCursor } = await client.listRevisions(table, { limit: 1 })
  expect(items.map(({ id }) => id)).toEqual([other.id])
  expect((await client.listRevisions(table, { cursor: nextCursor })).items.map(({ id }) => id)).toEqual([kept.id])
  await expect(client.listRevisions(table, { cursor: 'x' })).rejects.toMatchObject({ code: 'INVALID_INPUT', fields: [{ field: 'cursor' }] })
  await expect(client.listRevisions(table, { cursor: `+275760-01-01T00:00:00.000Z ${kept.id}` })).rejects.toMatchObject({ code: 'INVALID_INPUT', fields: [{ field: 'cursor' }] })

  const { version, kept: stayed } = await client.restoreRevision(table, kept.id, { version: second.version })
  expect(stayed).toEqual([])
  expect(await client.getValues(table)).toMatchObject({ values: { specs: { weight: 1 } }, version })
})

it('define an options page and fill it in', async () => {
  expect(await client.createOptionsPage(site)).toMatchObject({ key: 'site', version: 1 })
  expect(await client.updateOptionsPage({ key: 'site', expectedVersion: 1, patch: { title: 'Your site' } })).toMatchObject({ title: 'Your site', version: 2 })
  expect(await client.updateOptionsPage({ key: 'site', expectedVersion: 2, patch: { icon: 'cog' } })).toMatchObject({ icon: 'cog', version: 3 })
  expect(await client.updateOptionsPage({ key: 'site', expectedVersion: 3, patch: { icon: undefined } })).not.toHaveProperty('icon')
  const page = await client.getOptionsPage('site')
  expect(page).toMatchObject({ page: { title: 'Your site' }, groups: [{ key: 'about' }], values: {} })
  await client.setOptionsValues('site', { about: { wash: 'By hand' } }, { version: page.version })
  expect((await client.getOptionsPage('site')).values).toEqual({ about: { wash: 'By hand' } })
  await expect(client.setOptionsValues('site', {}, { version: page.version })).rejects.toMatchObject({ code: 'FIELDS_CHANGED' })

  user = { userId: 'bob', capabilities: ['fields.edit'] }
  expect(await client.listOptionsPages()).toEqual([])
  await expect(client.getOptionsPage('site')).rejects.toMatchObject({ code: 'FIELDS_FORBIDDEN', status: 403 })
  user = { userId: 'ann', capabilities: ['site.read'] }
  expect(await client.listOptionsPages()).toMatchObject([{ key: 'site' }])
  await expect(client.setOptionsValues('site', {}, { version: page.version })).rejects.toMatchObject({ code: 'FIELDS_FORBIDDEN' })
})

it('define a block and change it', async () => {
  expect(await client.createBlock({ key: 'quote', title: 'Quote', fieldGroupKeys: ['heading'] })).toMatchObject({ key: 'quote', origin: 'db' })
  const strategy = { kind: 'reject' } as const
  const { token } = await client.previewBlockChange({ key: 'quote', expectedVersion: 1, patch: { title: 'Words' }, strategy })
  expect(await client.applyBlockChange({ key: 'quote', impactToken: token, strategy })).toMatchObject({ title: 'Words' })
  for (const [expectedVersion, description] of [[2, 'What somebody said'], [3, undefined]] as const) {
    const preview = await client.previewBlockChange({ key: 'quote', expectedVersion, patch: { description }, strategy })
    expect((await client.applyBlockChange({ key: 'quote', impactToken: preview.token, strategy }))?.description).toBe(description)
  }
  await expect(client.previewBlockChange({ key: 'quote', expectedVersion: 4, strategy })).rejects.toMatchObject({ code: 'FIELDS_INVALID', status: 422, fields: [{ field: 'strategy' }] })
  expect((await client.listBlocks()).map(({ key }) => key).sort()).toEqual(['hero', 'quote'])
})
