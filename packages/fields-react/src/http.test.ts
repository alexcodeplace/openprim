// @vitest-environment node
import { createD1Client } from '@openprim/db/sqlite/d1'
import { fieldsSchema, pushSchema, registerFieldGroups, type FieldGroup, type FieldsDb, type FieldsDefinitionOptions } from '@openprim/fields'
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
let db: FieldsDb, stop: () => Promise<void>
let user: { userId: string; capabilities: string[] } | null, more: Partial<HandleFieldsOptions>

beforeAll(async () => {
  const started = await startD1()
  stop = started.stop
  db = createD1Client(started.binding as Parameters<typeof createD1Client>[0], { schema: fieldsSchema })
  await pushSchema(db)
  await registerFieldGroups(db, [
    { key: 'specs', label: 'Specifications', location: { entityType: 'product' }, fields: [{ key: 'weight', label: 'Weight', type: 'number', min: 0 }] },
    { ...care, key: 'sofas', title: 'Sofas', location: [[{ parameter: 'subType', operator: 'eq', value: 'sofa' }]] },
    // `where` does not tell the status, so nobody could save this one.
    { ...care, key: 'unsold', title: 'Unsold', location: [[{ parameter: 'entityType', operator: 'eq', value: 'product' }, { parameter: 'status', operator: 'neq', value: 'sold' }]] },
    { ...care, key: 'chairs', title: 'Chairs', location: [[{ parameter: 'subType', operator: 'eq', value: 'chair' }]] },
  ])
}, 120_000)
afterAll(() => stop?.())
beforeEach(() => {
  user = { userId: 'eve', capabilities: ['fields.edit', 'fields.define'] }
  more = { definitions: { authorization } }
  // A browser adds the address of the page to a relative one, and its origin to a change.
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (init.method === 'POST') headers.set('origin', SITE)
    return handleFields(new Request(new URL(url, SITE), { ...init, headers }), {
      db, origin: SITE, actor: () => user, mayEdit: ({ id }) => id !== 'locked', where: () => ({ subType: 'chair' }), ...more,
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
  for (const ask of [() => client.getValues(locked), () => client.setValues(locked, {})]) await expect(ask()).rejects.toMatchObject({ code: 'FIELDS_RECORD_NOT_FOUND', status: 404 })
  user = { userId: 'bob', capabilities: [] }
  await expect(client.getValues(chair)).rejects.toMatchObject({ code: 'PERMISSION_DENIED', status: 403 })
})

it('define a group and change it', async () => {
  expect(await client.createGroup(care)).toMatchObject({ key: 'care', version: 1, origin: 'db' })
  const strategy = { kind: 'reject' } as const
  const { token } = await client.previewGroupChange({ key: 'care', expectedVersion: 1, patch: { title: 'Cleaning' }, strategy })
  expect(await client.applyGroupChange({ key: 'care', impactToken: token, strategy })).toMatchObject({ title: 'Cleaning', version: 2 })
  expect((await client.listGroups()).find(({ key }) => key === 'care')).toMatchObject({ title: 'Cleaning' })
  await expect(client.createGroup({ ...care, key: 'Not a key' })).rejects.toMatchObject({ code: 'FIELDS_INVALID', status: 422 })

  user = { userId: 'bob', capabilities: ['fields.edit'] }
  expect(await client.listGroups()).toEqual([])
  await expect(client.createGroup({ ...care, key: 'other' })).rejects.toMatchObject({ code: 'FIELDS_FORBIDDEN', status: 403 })
  more = {}
  await expect(client.listGroups()).rejects.toMatchObject({ code: 'NOT_OFFERED', status: 404 })
})
