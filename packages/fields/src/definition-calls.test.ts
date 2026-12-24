import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import { defineFieldBlock, EMPTY_BLOCK_DOCUMENT_VERSION, getBlockDocument, type BlockDocument, type InlineBlockNode } from './blocks.js'
import * as calls from './definition-calls.js'
import type { FieldsBackupManifest, FieldsBackupPayload, FieldsBackupStore, FieldsLifecycleReader } from './definition-lifecycle.js'
import { resolveFieldGroups } from './definition-lifecycle.js'
import { pushSchema } from './migrate.js'
import { rowsOf } from './one-write.js'
import { defineOptionsPage, resolveOptionsPages } from './options.js'
import { saveBlocks } from './record-options.js'
import { getValues, setValues } from './record-values.js'
import type { FieldGroup } from './schema.js'

const actor: Actor = { userId: 'admin', capabilities: ['fields.edit', 'options.manage'] }
const authorization = { assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'v1' }) }
const group: FieldGroup = {
  key: 'profile', title: 'Profile', active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'person' }]],
  fields: [{ key: 'headline', name: 'headline', label: 'Headline', type: 'text', settings: {} }],
}
const site = { key: 'site', title: 'Site', position: 10, readCapability: 'options.read', writeCapability: 'options.write', manageCapability: 'options.manage' }
const ann = { type: 'person', id: 'ann' }

describe.each(await bothDatabases())('changes of field definitions on %s', (name, { db, teardown }) => {
  beforeAll(async () => {
    await pushSchema(db)
    await db.execute(sql`CREATE TABLE definition_log (what TEXT NOT NULL)`)
    await db.execute(sql`CREATE TABLE definition_backups (id TEXT NOT NULL, payload TEXT NOT NULL)`)
  })
  afterAll(() => teardown())

  const seen: calls.FieldsDefinitionChange[] = []
  const options = {
    authorization,
    onChange: (change: calls.FieldsDefinitionChange) => {
      seen.push(change)
      return [sql`INSERT INTO definition_log (what) VALUES (${change.action})`]
    },
  }
  const logged = async () => rowsOf<{ what: string }>(await db.execute(sql`SELECT what FROM definition_log`)).map(({ what }) => what)

  it('creates and changes a group with the same calls', async () => {
    for (let time = 1; time <= 2; time++) expect(await calls.createFieldGroup(db, actor, { definition: group, operationId: 'group-1' }, options)).toMatchObject({ key: 'profile', version: 1 })

    const strategy = { kind: 'reject' } as const
    const { token } = await calls.previewFieldGroupChange(db, actor, { key: 'profile', expectedVersion: 1, patch: { title: 'About' }, strategy }, options)
    const change = { key: 'profile', impactToken: token, strategy, operationId: 'group-2' }
    await expect(calls.applyFieldGroupChange(db, actor, { ...change, key: 'other' }, options)).rejects.toMatchObject({ field: 'key' })
    await expect(calls.applyFieldGroupChange(db, actor, change, { authorization, onChange: () => [sql`INSERT INTO definition_log (what) VALUES (NULL)`] })).rejects.toThrow()
    expect((await resolveFieldGroups(db)).find(({ key }) => key === 'profile')).toMatchObject({ title: 'Profile', version: 1 })
    expect(await calls.applyFieldGroupChange(db, actor, change, options)).toMatchObject({ title: 'About', version: 2 })
    expect(seen.map(({ action, key, userId }) => [action, key, userId])).toEqual([['group.created', 'profile', 'admin'], ['group.changed', 'profile', 'admin']])
    expect(await logged()).toEqual(['group.created', 'group.changed'])
  })

  const saved = async (reader: FieldsLifecycleReader, id: string) => {
    const [row] = rowsOf<{ payload: string }>(await reader.execute(sql`SELECT payload FROM definition_backups WHERE id = ${id}`))
    if (!row) throw new Error('no such backup')
    return row.payload
  }
  const backups: FieldsBackupStore = {
    verify: async (reader, id, scopeHash, corpusVersion, corpusHash, itemCounts) =>
      ({ id, scopeHash, corpusVersion, corpusHash, itemCounts, byteCount: new TextEncoder().encode(await saved(reader, id)).byteLength, immutable: true }),
    read: async (reader, manifest) => ({ manifest, payload: JSON.parse(await saved(reader, manifest.id)) }),
  }

  it('deletes values only with a backup, and brings them back', async () => {
    await setValues(db, actor, ann, { profile: { headline: 'Carpenter' } })
    const target = { kind: 'group', key: 'profile' } as const, payload = JSON.stringify(await calls.exportFieldsBackup(db, actor, target, options))
    await db.execute(sql`INSERT INTO definition_backups (id, payload) VALUES ('backup-1', ${payload})`)
    const strategy = { kind: 'purgeValues', backupId: 'backup-1' } as const
    const { token } = await calls.previewFieldGroupChange(db, actor, { key: 'profile', expectedVersion: 2, patch: { active: false }, strategy }, options)
    const change = { key: 'profile', impactToken: token, strategy, operationId: 'group-3' }
    await expect(calls.applyFieldGroupChange(db, actor, change, options)).rejects.toMatchObject({ code: 'backup-invalid' })
    if (name === 'D1') {
      const unread = { ...backups, verify: async (_db: unknown, ...rest: [string, string, string, string, Readonly<Record<string, number>>]) => backups.verify(db, ...rest) }
      await expect(calls.applyFieldGroupChange(db, actor, change, { ...options, backups: unread })).rejects.toMatchObject({ code: 'backup-invalid' })
    }
    await calls.applyFieldGroupChange(db, actor, change, { ...options, backups })
    const manifest = (seen.at(-1)!.detail as { backup: FieldsBackupManifest }).backup
    expect(manifest).toMatchObject({ id: 'backup-1' })
    expect(rowsOf(await db.execute(sql`SELECT node_id FROM field_value_nodes WHERE group_key = 'profile'`))).toEqual([])

    const { destinationCorpusHash } = await calls.previewFieldsBackupRestore(db, actor, { ...target, manifest }, { ...options, backups })
    await expect(calls.previewFieldsBackupRestore(db, actor, { kind: 'group', key: 'other', manifest }, { ...options, backups })).rejects.toThrow()
    await calls.restoreFieldsBackup(db, actor, { ...target, manifest, destinationCorpusHash, operationId: 'restore-1' }, { ...options, backups })
    expect((await getValues(db, ann)).values).toEqual({ profile: { headline: 'Carpenter' } })
    expect(seen.at(-1)).toMatchObject({ action: 'backup.restored', key: 'profile', detail: { kind: 'backupRestored' } })
  })

  it('does not empty a required read-only field when a group changes', async () => {
    const text = (key: string, more: object = {}) => ({ key, name: key, label: key, type: 'text' as const, settings: {}, ...more })
    const tag: FieldGroup = { ...group, key: 'tag', title: 'Tag', fields: [text('code', { readOnly: true, required: true }), text('note')] }, cid = { type: 'person', id: 'cid' }
    await calls.createFieldGroup(db, actor, { definition: tag, operationId: 'tag-1' }, options)
    await setValues(db, { ...actor, capabilities: [...actor.capabilities, 'fields.editReadOnly'] }, cid, { tag: { code: 'C1', note: 'One' } })
    const change = (from: string) => calls.previewFieldGroupChange(db, actor,
      { key: 'tag', expectedVersion: 1, patch: { title: 'Tags' }, strategy: { kind: 'migrateValues', mappings: [{ from: [from], to: null }] } }, options)
    await expect(change('code')).rejects.toMatchObject({ code: 'validation', field: 'migration.tag.code' })
    await expect(change('note')).resolves.toMatchObject({ groupKey: 'tag' })
    expect((await getValues(db, cid)).values).toEqual({ tag: { code: 'C1', note: 'One' } })
  })

  it('does the same for documents with a block from the code', async () => {
    const plaque: FieldGroup = { ...group, key: 'plaque', location: [[{ parameter: 'surface', operator: 'eq', value: 'block' }]] }, codeBlocks = [defineFieldBlock({ key: 'ribbon', title: 'Ribbon', fieldGroupKeys: ['plaque'] })]
    const withCode = { ...options, backups, codeBlocks }, bob = { type: 'person', id: 'bob' }, target = { kind: 'group', key: 'plaque' } as const
    await calls.createFieldGroup(db, actor, { definition: plaque, operationId: 'plaque-1' }, options)
    const document: BlockDocument = { version: 1, roots: [{ kind: 'inline', id: 'top', type: 'ribbon', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'plaque', definitionRevision: 1, values: { headline: 'New' } }] }] }
    await saveBlocks(db, actor, { ref: bob, document, version: EMPTY_BLOCK_DOCUMENT_VERSION, parentRevisionId: 'v1' }, { codeBlocks })
    const roots = async () => (await getBlockDocument(db, actor, { ref: bob }, withCode))?.document.roots

    const payload = JSON.stringify(await calls.exportFieldsBackup(db, actor, target, withCode)), strategy = { kind: 'purgeValues', backupId: 'backup-plaque' } as const
    await db.execute(sql`INSERT INTO definition_backups (id, payload) VALUES ('backup-plaque', ${payload})`)
    const { token } = await calls.previewFieldGroupChange(db, actor, { key: 'plaque', expectedVersion: 1, patch: { active: false }, strategy }, withCode)
    await calls.applyFieldGroupChange(db, actor, { key: 'plaque', impactToken: token, strategy, operationId: 'plaque-2' }, withCode)
    expect(await roots()).toBeUndefined()
    const { backup: manifest } = seen.at(-1)!.detail as { backup: FieldsBackupManifest }
    const { destinationCorpusHash } = await calls.previewFieldsBackupRestore(db, actor, { ...target, manifest }, withCode)
    await calls.restoreFieldsBackup(db, actor, { ...target, manifest, destinationCorpusHash, operationId: 'plaque-3' }, withCode)
    expect(await roots()).toMatchObject([{ id: 'top', type: 'ribbon' }])

    // A backup of another block on the same page.
    await calls.createFieldBlock(db, actor, { definition: { key: 'stamp', title: 'Stamp', fieldGroupKeys: ['plaque'] }, operationId: 'stamp-1' }, withCode)
    const [ribbon] = document.roots as InlineBlockNode[], both = { ...document, roots: [ribbon!, { ...ribbon!, id: 'below', type: 'stamp' }] }
    await saveBlocks(db, actor, { ref: bob, document: both, version: (await getBlockDocument(db, actor, { ref: bob }, withCode))!.version, parentRevisionId: 'v2' }, { codeBlocks })
    expect(await calls.exportFieldsBackup(db, actor, { kind: 'block', key: 'stamp' }, withCode)).toMatchObject({ blockDocuments: [{ ref: { entityId: 'bob' } }] })
  })

  it('does the same for blocks and options pages', async () => {
    await calls.createFieldBlock(db, actor, { definition: { key: 'hero', title: 'Hero', fieldGroupKeys: ['profile'] }, operationId: 'block-1' }, options)
    const strategy = { kind: 'reject' } as const
    const { token } = await calls.previewFieldBlockChange(db, actor, { key: 'hero', expectedVersion: 1, patch: { title: 'Big picture' }, strategy }, options)
    expect(await calls.applyFieldBlockChange(db, actor, { key: 'hero', impactToken: token, strategy, operationId: 'block-2' }, options)).toMatchObject({ title: 'Big picture' })

    await calls.createOptionsPage(db, actor, { definition: site, operationId: 'page-1' }, options)
    expect(await calls.updateOptionsPage(db, actor, { key: 'site', patch: { title: 'Shop' }, expectedVersion: 1, operationId: 'page-2' }, options)).toMatchObject({ title: 'Shop', version: 2 })
    await calls.createFieldBlock(db, actor, { definition: { key: 'unused', title: 'Unused', fieldGroupKeys: ['profile'] }, operationId: 'block-3' }, { authorization })
    // On D1, also a block that nobody uses needs a backup before it is deleted.
    if (name === 'PostgreSQL') {
      const removal = await calls.previewFieldBlockChange(db, actor, { key: 'unused', expectedVersion: 1, delete: true, strategy }, options)
      const change = { impactToken: removal.token, strategy, operationId: 'block-4' }
      await expect(calls.applyFieldBlockChange(db, actor, { ...change, key: 'hero' }, options)).rejects.toMatchObject({ field: 'key' })
      expect(await calls.applyFieldBlockChange(db, actor, { ...change, key: 'unused' }, { authorization })).toBeNull()
    }
    const impact = await calls.previewOptionsPageDeactivation(db, actor, { key: 'site', expectedVersion: 2 }, options)
    expect(await calls.applyOptionsPageDeactivation(db, actor, { key: 'site', impactToken: impact.token, strategy: { kind: 'retain' }, operationId: 'page-3' }, options)).toMatchObject({ active: false })
    expect(seen.slice(-5).map(({ action }) => action)).toEqual(['block.created', 'block.changed', 'optionsPage.created', 'optionsPage.changed', 'optionsPage.changed'])
  })

  it('asks for the same rights before it restores a backup, and leaves alone what code owns', async () => {
    const chief: Actor = { userId: 'chief', capabilities: ['fields.edit', 'options.manage', 'shop.manage'] }, only = (...capabilities: string[]): Actor => ({ userId: 'chief', capabilities })
    const badge: FieldGroup = { ...group, key: 'badge', title: 'Badge' }, banner = { key: 'banner', title: 'Banner', fieldGroupKeys: ['badge'] }
    const home = defineOptionsPage({ ...site, key: 'home', title: 'Home' }), shop = { ...site, key: 'shop', title: 'Shop', parentKey: 'home' }
    const own = { authorization, codePages: [home] }
    await calls.createFieldGroup(db, chief, { definition: badge, operationId: 'badge-1' }, own)
    await setValues(db, chief, ann, { badge: { headline: 'Chair' } })
    await calls.createFieldBlock(db, chief, { definition: banner, operationId: 'banner-1' }, own)
    await calls.createOptionsPage(db, chief, { definition: shop, operationId: 'shop-1' }, own)

    const keep = async (target: calls.FieldsBackupTarget, counts: (payload: FieldsBackupPayload) => Record<string, number>) => {
      const payload = await calls.exportFieldsBackup(db, chief, target, own), id = `backup-${target.key}`, text = JSON.stringify(payload)
      await db.execute(sql`INSERT INTO definition_backups (id, payload) VALUES (${id}, ${text})`)
      const manifest: FieldsBackupManifest = { id, scopeHash: 'scope', corpusVersion: '1', corpusHash: 'corpus', itemCounts: counts(payload), byteCount: new TextEncoder().encode(text).byteLength, immutable: true }
      return { ...target, manifest }
    }
    const groupBackup = await keep({ kind: 'group', key: 'badge' }, ({ values = [] }) => ({ nodes: 1, entities: values.length, documents: 0, revisions: 0 }))
    const blockBackup = await keep({ kind: 'block', key: 'banner' }, ({ blockDefinitions }) => ({ documents: 0, definitionVersions: blockDefinitions![0]!.native!.revisions.length }))
    const pageBackup = await keep({ kind: 'optionsPage', key: 'shop' }, () => ({ values: 0, revisions: 0 }))
    await calls.updateOptionsPage(db, chief, { key: 'shop', patch: { manageCapability: 'shop.manage' }, expectedVersion: 1, operationId: 'shop-2' }, own)

    const definitions = () => db.execute(sql`SELECT key, version, origin FROM field_group_definitions UNION ALL SELECT key, version, origin FROM field_block_definitions
      UNION ALL SELECT key, version, origin FROM field_options_definitions ORDER BY key`)
    const before = rowsOf(await definitions())
    const refused = async (backup: typeof pageBackup, error: object, settings: Partial<calls.FieldsDefinitionOptions> = {}, who = chief) => {
      const asked = { ...own, backups, ...settings }
      await expect(calls.previewFieldsBackupRestore(db, who, backup, asked)).rejects.toMatchObject(error)
      await expect(calls.restoreFieldsBackup(db, who, { ...backup, destinationCorpusHash: '0'.repeat(64), operationId: 'refused' }, asked)).rejects.toMatchObject(error)
    }
    const without = (action: string, entityType: string, entityId: string) => ({ authorization: {
      ...authorization,
      assert: (_actor: Actor, asked: string, ref: { entityType: string; entityId: string }) => {
        if (asked === action && ref.entityType === entityType && ref.entityId === entityId) throw new Error('no')
      },
    } })
    const denied = { code: 'access-denied' }, codeOwned = (key: string) => ({ code: 'validation', field: key })

    await refused(pageBackup, denied, without('manageDefinitions', 'fields-options-definition', 'shop'))
    await refused(pageBackup, denied, without('write', 'options', 'shop'))
    await refused(pageBackup, denied, {}, only('options.manage')) // the page as it is now
    await refused(pageBackup, denied, {}, only('shop.manage')) // the page in the backup
    await refused(pageBackup, codeOwned('shop'), { codePages: [home, defineOptionsPage(shop)] })
    await refused(groupBackup, denied, without('manageDefinitions', 'fields-group-definition', 'badge'))
    await refused(groupBackup, denied, without('write', 'person', 'ann'))
    await refused(groupBackup, { code: 'validation' }, { codeGroups: [{ ...badge, origin: 'code' }] })
    await refused(blockBackup, denied, without('manageDefinitions', 'fields-block-definition', 'banner'))
    await refused(blockBackup, codeOwned('banner'), { codeBlocks: [defineFieldBlock(banner)] })
    for (const backup of [pageBackup, groupBackup, blockBackup]) {
      await refused(backup, denied, { authorization: { ...authorization, assertDefinitionMigration: () => { throw new Error('no') } } })
    }
    expect(rowsOf(await definitions())).toEqual(before)

    // Registered from code, and not named in the options.
    await db.execute(sql`UPDATE field_options_definitions SET origin = 'code' WHERE key = 'shop'`)
    await db.execute(sql`UPDATE field_group_definitions SET origin = 'code' WHERE key = 'badge'`)
    await db.execute(sql`UPDATE field_block_definitions SET origin = 'code' WHERE key = 'banner'`)
    await refused(pageBackup, codeOwned('shop'))
    await refused(groupBackup, { code: 'not-found' })
    await refused(blockBackup, codeOwned('banner'))
    await db.execute(sql`UPDATE field_options_definitions SET origin = 'db' WHERE key = 'shop'`)

    // With every right, it comes back below the page that code defines.
    const { destinationCorpusHash } = await calls.previewFieldsBackupRestore(db, chief, pageBackup, { ...own, backups })
    await calls.restoreFieldsBackup(db, chief, { ...pageBackup, destinationCorpusHash, operationId: 'shop-3' }, { ...own, backups })
    expect((await resolveOptionsPages(db, { codePages: [home] })).find(({ key }) => key === 'shop')).toMatchObject({ origin: 'db', version: 3, manageCapability: 'options.manage' })
  })
})
