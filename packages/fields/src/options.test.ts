import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { bothDatabases } from './d1-harness.js'
import * as calls from './definition-calls.js'
import { fieldsRequestHash } from './definition-lifecycle.js'
import { registerFieldGroups } from './groups.js'
import { pushSchema } from './migrate.js'
import type { FieldsChange } from './record-change.js'
import { makePgHarness } from './pg-harness.js'
import { canonicalFieldGroupHash, type FieldGroup } from './schema.js'
import { fieldsRecursiveEavForwardMigrationSql } from './migrations/recursive-eav.js'
import { fieldsRuntimeMigrationSql } from './revisions.js'
import {
  createOptionsPage,
  defineOptionsPage,
  getOptionsValues,
  previewOptionsPageDeactivation,
  applyOptionsPageDeactivation,
  resolveOptionsPages,
  setOptionsValues,
  updateOptionsPage,
} from './options.js'
import type { FieldsAuthorization, FieldsContext } from './types.js'
import type { Actor } from '@openprim/util/actor'

const group: FieldGroup = Object.freeze({
  key: 'options_profile',
  title: 'Options Profile',
  active: true,
  location: Object.freeze([Object.freeze([{ parameter: 'optionsPage', operator: 'eq' as const, value: 'site' }])]),
  fields: Object.freeze([
    Object.freeze({ key: 'headline', name: 'headline', label: 'Headline', type: 'text', settings: Object.freeze({ maxLength: 80 }) }),
  ]),
})
const definition = Object.freeze({
  key: 'site', title: 'Site Settings', readCapability: 'options.read', writeCapability: 'options.write', manageCapability: 'options.manage', position: 10,
})

let teardown: (() => Promise<void>) | undefined
afterEach(async () => { await teardown?.(); teardown = undefined })

function context(capabilities: readonly string[] = ['options.read','options.write','options.manage']): FieldsContext {
  const actor: Actor = Object.freeze({ userId: 'admin-1', capabilities: capabilities })
  const authorization: FieldsAuthorization = Object.freeze({ assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'policy-1' }) })
  return Object.freeze({ actor, authorization })
}
function person(capabilities?: readonly string[]) {
  const { actor, authorization } = context(capabilities)
  return { actor: actor!, options: { authorization: authorization as FieldsAuthorization } }
}
async function fixture() {
  const harness = await makePgHarness(); teardown = harness.teardown
  for (const statement of fieldsRecursiveEavForwardMigrationSql('postgres')) await harness.db.execute(sql.raw(statement))
  for (const statement of fieldsRuntimeMigrationSql('postgres')) await harness.db.execute(sql.raw(statement))
  const hash = await canonicalFieldGroupHash(group)
  const now = new Date('2026-08-22T00:00:00.000Z').toISOString()
  await harness.db.execute(sql`INSERT INTO field_group_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES (${group.key},'db',1,true,1,${hash},${JSON.stringify(group)},${now},${now})`)
  await harness.db.execute(sql`INSERT INTO field_definition_versions (group_key,revision,canonical_hash,definition,origin,created_at) VALUES (${group.key},1,${hash},${JSON.stringify(group)},'db',${now})`)
  return harness
}

describe.each(await bothDatabases())('values of an options page on %s', (_name, { db, teardown }) => {
  afterAll(() => teardown())

  it('saves with the same call, keeps what is left out, and stops the second of two people', async () => {
    const { actor, options } = person(), seen: string[] = []
    const heard = { ...options, onChange: ({ action, type, id }: FieldsChange) => { seen.push(`${action} ${type} ${id}`); return [] } }
    await pushSchema(db)
    await registerFieldGroups(db, [{ ...group, fields: [...group.fields, { key: 'footer', name: 'footer', label: 'Footer', type: 'text', settings: {} }] }])
    await calls.createOptionsPage(db, actor, { definition, operationId: 'page' }, options)
    const { version, values } = await getOptionsValues(db, actor, { key: 'site' }, options)
    expect(values).toEqual({})
    const command = { key: 'site', values: { options_profile: { headline: 'Hello', footer: 'Bye' } }, expectedVersion: version, operationId: 'first' }
    const first = await setOptionsValues(db, actor, command, heard)
    expect(await setOptionsValues(db, actor, command, heard)).toMatchObject({ version: first.version })
    await expect(setOptionsValues(db, actor, { ...command, operationId: 'second' }, heard)).rejects.toMatchObject({ code: 'stale-version' })
    await expect(setOptionsValues(db, actor, { ...command, values: { other: {} }, expectedVersion: first.version, operationId: 'third' }, heard)).rejects.toMatchObject({ code: 'validation' })
    const next = await setOptionsValues(db, actor, { key: 'site', values: { options_profile: { headline: 'Hi' } }, expectedVersion: first.version, operationId: 'fourth' }, heard)
    expect(await getOptionsValues(db, actor, { key: 'site' }, options)).toMatchObject({ values: { options_profile: { headline: 'Hi', footer: 'Bye' } }, version: next.version })
    expect(seen).toEqual(['options.saved options site', 'options.saved options site'])
  })
})

describe.each(await bothDatabases())('read-only fields of an options page on %s', (_name, { db, teardown }) => {
  afterAll(() => teardown())

  it('change only for somebody with the right fields.editReadOnly', async () => {
    const field = (key: string, type: string, more: object = {}) => ({ key, name: key, label: key, type, settings: {}, ...more }), readOnly = true
    const price = field('price', 'number', { readOnly, defaultValue: 10 })
    const facts = {
      key: 'shop_facts', title: 'Facts', active: true, location: [[{ parameter: 'optionsPage', operator: 'eq', value: 'shop' }]],
      fields: [
        field('title', 'text'), field('score', 'number', { readOnly }), field('note', 'richText', { readOnly }),
        field('since', 'date', { readOnly, settings: { inputFormat: 'Y-m-d', displayFormat: 'Y-m-d', returnFormat: 'Y-m-d' } }),
        field('box', 'group', { settings: { fields: [price] } }), field('rows', 'repeater', { settings: { fields: [price] } }),
        field('parts', 'flexible', { settings: { layouts: [{ key: 'offer', name: 'offer', label: 'Offer', fields: [price] }] } }),
      ],
    } as unknown as FieldGroup
    const { actor: admin, options: { authorization } } = person(), options = { authorization, sanitizer: { sanitizeHtml: (html: string) => html } }
    const { actor: editor } = person(['options.read', 'options.write']), { actor: chief } = person(['options.read', 'options.write', 'fields.editReadOnly'])
    await pushSchema(db)
    await registerFieldGroups(db, [facts])
    await calls.createOptionsPage(db, admin, { definition: { ...definition, key: 'shop', title: 'Shop' }, operationId: 'shop' }, options)
    const read = () => getOptionsValues(db, editor, { key: 'shop' }, options)
    const save = async (actor: Actor, values: Record<string, unknown>) =>
      setOptionsValues(db, actor, { key: 'shop', values: { shop_facts: values }, expectedVersion: (await read()).version, operationId: crypto.randomUUID() }, options)
    const refused = (at: string) => ({ field: `shop_facts.${at}`, detail: 'is read-only' })
    const row = (rowId: string, price: number) => ({ rowId, values: { price } }), offer = (price: number) => ({ rowId: 'a', layoutKey: 'offer', values: { price } })
    const values = { title: 'Hello', score: 7.5, note: '<p>Hi</p>', since: '2026-08-22', box: { price: 1 }, rows: [row('a', 3)], parts: [offer(3)] }

    await expect(save(editor, { score: 7.5 })).rejects.toMatchObject(refused('score'))
    await save(chief, values)
    await save(editor, { ...values, title: 'Bye' })
    await save(editor, { title: 'Only this' })
    for (const [at, change] of [
      ['score', { score: 8 }], ['score', { score: null }], ['note', { note: '<p>Bye</p>' }], ['since', { since: '2026-08-23' }], ['box.price', { box: { price: 2 } }],
      ['rows.0.price', { rows: [row('a', 4)] }], ['parts.0.price', { parts: [offer(4)] }], ['rows.1.price', { rows: [row('a', 3), row('b', 11)] }],
    ] as const) await expect(save(editor, { title: 'Late', ...change })).rejects.toMatchObject(refused(at))
    expect((await read()).values).toEqual({ shop_facts: { ...values, title: 'Only this' } })

    // A new row can have the default.
    await save(editor, { rows: [row('a', 3), row('b', 10)] })
    await save(chief, { score: 8 })
    expect((await read()).values).toMatchObject({ shop_facts: { title: 'Only this', score: 8, rows: [row('a', 3), row('b', 10)] } })
  })
})

describe('options pages', () => {
  it('resolves code as authoritative while retaining DB collision metadata', async () => {
    const { db } = await fixture()
    await db.transaction((tx) => createOptionsPage(tx, definition, context(), { operationId: 'options:create' }))
    const code = defineOptionsPage({ ...definition, title: 'Code Settings' })
    const resolved = await resolveOptionsPages(db, { codePages: [code] })
    expect(resolved).toEqual([expect.objectContaining({ key: 'site', title: 'Code Settings', origin: 'code', shadowedDbVersion: 1 })])
  })

  it('creates and updates immutable definition revisions with exact operation replay', async () => {
    const { db } = await fixture()
    const created = await db.transaction((tx) => createOptionsPage(tx, definition, context(), { operationId: 'options:create' }))
    const replay = await db.transaction((tx) => createOptionsPage(tx, definition, context(), { operationId: 'options:create' }))
    expect(replay).toEqual(created)

    const updated = await db.transaction((tx) => updateOptionsPage(tx, 'site', { title: 'Changed' }, 1, context(), { operationId: 'options:update' }))
    const updateReplay = await db.transaction((tx) => updateOptionsPage(tx, 'site', { title: 'Changed' }, 1, context(), { operationId: 'options:update' }))
    expect(updateReplay).toEqual(updated)
    expect(updated).toMatchObject({ version: 2, title: 'Changed' })
    const versions = await db.transaction((tx) => tx.execute<{ revision: number; definition: unknown }>(sql`SELECT revision,definition FROM field_options_definition_versions WHERE options_key='site' ORDER BY revision`))
    expect(versions.map((row) => row.revision)).toEqual([1,2])
  })

  it('keeps the legacy update hash and conflicts when an operation changes from omission to clear', async () => {
    const { db } = await fixture()
    const original = await db.transaction(tx => createOptionsPage(tx, { ...definition, menuTitle: 'Settings' }, context(), { operationId: 'create-options' }))
    const omit = { title: definition.title }
    const clear = { ...omit, menuTitle: undefined }
    const legacyHash = await fieldsRequestHash({ kind: 'update-options-page', key: 'site', expectedVersion: 1, patch: omit })
    const existing = { operationId: 'legacy-update' }
    await db.execute(sql`INSERT INTO fields_operation_receipts (operation_id, kind, principal_scope, request_hash, result)
      VALUES (${existing.operationId}, 'fields:update-options-page', 'principal:admin-1', ${legacyHash}, '{"key":"site","version":1}')`)
    await expect(db.transaction(tx => updateOptionsPage(tx, 'site', omit, 1, context(), existing))).resolves.toEqual(original)
    await expect(db.transaction(tx => updateOptionsPage(tx, 'site', clear, 1, context(), existing)))
      .rejects.toMatchObject({ code: 'operation-conflict' })

    const changed = { operationId: 'clear-option' }
    const applied = await db.transaction(tx => updateOptionsPage(tx, 'site', clear, 1, context(), changed))
    expect(applied).not.toHaveProperty('menuTitle')
    await expect(db.transaction(tx => updateOptionsPage(tx, 'site', clear, 1, context(), changed))).resolves.toEqual(applied)
    await expect(db.transaction(tx => updateOptionsPage(tx, 'site', omit, 1, context(), changed)))
      .rejects.toMatchObject({ code: 'operation-conflict' })
  })

  it('uses separate read/write capabilities, recursive EAV versions, and exact write replay', async () => {
    const { db } = await fixture()
    await db.transaction((tx) => createOptionsPage(tx, definition, context(), { operationId: 'options:create' }))
    const { actor, options } = person()
    const empty = await getOptionsValues(db, actor, { key: 'site' }, options)
    const command = { key: 'site', values: { options_profile: { headline: 'Hello' } }, expectedVersion: empty.version, operationId: 'options:write' }
    const result = await setOptionsValues(db, actor, command, options)
    const replay = await db.transaction((tx) => setOptionsValues(tx, actor, command, options))
    expect(replay.version).toBe(result.version)
    expect(await getOptionsValues(db, actor, { key: 'site' }, options)).toMatchObject({ values: { options_profile: { headline: 'Hello' } }, version: result.version })
    await expect(getOptionsValues(db, person(['options.write','options.manage']).actor, { key: 'site' }, options)).rejects.toMatchObject({ code: 'access-denied' })
    await expect(setOptionsValues(db, person(['options.read','options.manage']).actor, { ...command, expectedVersion: result.version, operationId: 'options:denied' }, options)).rejects.toMatchObject({ code: 'access-denied' })
  })

  it('binds deactivation to the value corpus and supports authorized exact replay', async () => {
    const { db } = await fixture()
    await db.transaction((tx) => createOptionsPage(tx, definition, context(), { operationId: 'options:create' }))
    const { actor, options } = person()
    const empty = await getOptionsValues(db, actor, { key: 'site' }, options)
    await setOptionsValues(db, actor, { key: 'site', values: { options_profile: { headline: 'Bound' } }, expectedVersion: empty.version, operationId: 'options:write' }, options)
    const impact = await previewOptionsPageDeactivation(db, 'site', 1, context())
    const applied = await db.transaction((tx) => applyOptionsPageDeactivation(tx, impact.token, { kind: 'retain' }, 'options:deactivate', context()))
    const replay = await db.transaction((tx) => applyOptionsPageDeactivation(tx, impact.token, { kind: 'retain' }, 'options:deactivate', context()))
    expect(applied).toMatchObject({ active: false, version: 2 })
    expect(replay).toEqual(applied)
  })
})
