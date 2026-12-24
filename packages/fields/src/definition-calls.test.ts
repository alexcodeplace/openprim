import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import * as calls from './definition-calls.js'
import type { FieldsBackupManifest, FieldsBackupStore, FieldsLifecycleReader } from './definition-lifecycle.js'
import { resolveFieldGroups } from './definition-lifecycle.js'
import { pushSchema } from './migrate.js'
import { rowsOf } from './one-write.js'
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

  it('deletes values only with a backup, and brings them back', async () => {
    await setValues(db, actor, ann, { profile: { headline: 'Carpenter' } })
    const target = { kind: 'group', key: 'profile' } as const, payload = JSON.stringify(await calls.exportFieldsBackup(db, actor, target, options))
    await db.execute(sql`INSERT INTO definition_backups (id, payload) VALUES ('backup-1', ${payload})`)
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
})
