import { sql } from 'drizzle-orm'
import { assertDefinitionMigration, assertFieldsAuthorized, assertPrincipalCapability, fieldsRequestHash, groupDefinitionRef } from './definition-lifecycle.js'
import { __fieldBlockLifecycleInternals } from './blocks.js'
import type { FieldsImportPlan } from './import.js'
import { __optionsLifecycleInternals, type FieldsReader, type OptionsPageDefinition } from './options.js'
import { canonicalFieldGroupHash } from './schema.js'
import { requireAuthorizedFieldsContext, type FieldsContext } from './types.js'

type StoredDefinition = { kind: 'group' | 'block' | 'options'; key: string; origin: string; canonicalHash: string; active: unknown; definition: string | null }

const blockDefinitionRef = (key: string) => ({ entityType: 'fields-block-definition', entityId: key })

async function readRows<Row>(db: FieldsReader, query: Parameters<FieldsReader['execute']>[0]): Promise<readonly Row[]> {
  const result = await db.execute(query)
  return (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as readonly Row[]
}

/** An import that writes a definition or the values of an options page needs the rights that doing it by hand needs. */
export async function authorizeImportedDefinitions(
  db: FieldsReader,
  { manifest, policy }: Pick<FieldsImportPlan, 'manifest' | 'policy'>,
  codePages: readonly OptionsPageDefinition[],
  context: FieldsContext,
): Promise<void> {
  const { groups, versions, blocks, blockVersions, optionsPages } = manifest.definitions
  const pageValues = manifest.options ?? []
  if (groups.length + versions.length + blocks.length + blockVersions.length + optionsPages.length + pageValues.length === 0) return
  const authorized = requireAuthorizedFieldsContext(context)
  const stored = await readRows<StoredDefinition>(db, sql`
    SELECT 'group' AS kind, key, origin, canonical_hash AS "canonicalHash", active, CAST(NULL AS text) AS definition FROM field_group_definitions
    UNION ALL SELECT 'block', key, origin, canonical_hash, active, CAST(NULL AS text) FROM field_block_definitions
    UNION ALL SELECT 'options', key, origin, canonical_hash, active, CAST(definition AS text) FROM field_options_definitions`)
  const find = (kind: StoredDefinition['kind'], key: string) => stored.find((row) => row.kind === kind && row.key === key)
  const isKept = (row: StoredDefinition | undefined) => row !== undefined && row.origin !== 'code' && policy === 'preserveDestination'
  // An import also switches a page or block on again. D1 gives 0 and 1 for false and true.
  const isWritten = (row: StoredDefinition | undefined, canonicalHash: string, active = true) =>
    !isKept(row) && (row?.canonicalHash !== canonicalHash || Boolean(row.active) !== active)

  const usedBy = new Set<string>()
  const useIn = async (key: string, values: boolean) => {
    // Not LIKE: D1 takes a pattern of fifty bytes at most, and a key can be longer.
    const mentions = (column: string) => sql`replace(CAST(${sql.identifier(column)} AS text), ${`"${key}"`}, '') <> CAST(${sql.identifier(column)} AS text)`
    const rows = await readRows<{ entityType: string }>(db, sql`
      SELECT entity_type AS "entityType" FROM field_value_nodes WHERE ${values ? sql`group_key = ${key}` : sql`1 = 0`}
      UNION SELECT entity_type FROM field_revisions WHERE ${mentions('definition_versions')} OR ${mentions('block_document')}
      UNION SELECT entity_type FROM field_block_documents WHERE ${mentions('document')}
      UNION SELECT 'reusableBlock' FROM field_reusable_blocks WHERE ${mentions('document')}`)
    for (const { entityType } of rows) usedBy.add(entityType)
  }
  for (const group of groups) {
    const row = find('group', group.key)
    if (!isWritten(row, await canonicalFieldGroupHash(group), group.active)) continue
    await assertFieldsAuthorized(context, 'manageDefinitions', groupDefinitionRef(group.key))
    if (row) await useIn(group.key, true)
  }
  for (const block of blocks) {
    const row = find('block', block.key)
    if (!isWritten(row, await fieldsRequestHash(__fieldBlockLifecycleInternals.normalizeDefinition(block)))) continue
    await assertFieldsAuthorized(context, 'manageDefinitions', blockDefinitionRef(block.key))
    if (row) await useIn(block.key, false)
  }
  await authorizeNewVersions(db, versions, blockVersions, context)
  if (usedBy.size > 0) await assertDefinitionMigration(context, [...usedBy])

  const parsePage = (row: StoredDefinition) => __optionsLifecycleInternals.normalizeOptionsPage(JSON.parse(row.definition!) as OptionsPageDefinition)
  for (const imported of optionsPages) {
    const page = __optionsLifecycleInternals.normalizeOptionsPage(imported), row = find('options', page.key)
    if (!isWritten(row, await fieldsRequestHash(page))) continue
    await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-options-definition', entityId: page.key })
    assertPrincipalCapability(authorized, (codePages.find(({ key }) => key === page.key) ?? (row ? parsePage(row) : page)).manageCapability)
  }
  for (const { pageKey } of pageValues) {
    const row = find('options', pageKey)
    const page = codePages.find(({ key }) => key === pageKey) ?? (isKept(row) ? undefined : optionsPages.find(({ key }) => key === pageKey)) ?? (row && parsePage(row))
    if (page) assertPrincipalCapability(authorized, page.writeCapability)
  }
}

/** A file can hold versions of a definition without the definition itself. They are written too. */
async function authorizeNewVersions(
  db: FieldsReader,
  versions: FieldsImportPlan['manifest']['definitions']['versions'],
  blockVersions: FieldsImportPlan['manifest']['definitions']['blockVersions'],
  context: FieldsContext,
): Promise<void> {
  if (versions.length + blockVersions.length === 0) return
  const rows = await readRows<{ kind: string; key: string; canonicalHash: string }>(db, sql`
    SELECT 'group' AS kind, group_key AS key, canonical_hash AS "canonicalHash" FROM field_definition_versions
    UNION ALL SELECT 'block', block_key, canonical_hash FROM field_block_definition_versions`)
  const known = new Set(rows.map(({ kind, key, canonicalHash }) => `${kind}:${key}@${canonicalHash}`))
  const groupKeys = versions.filter((version) => !known.has(`group:${version.groupKey}@${version.canonicalHash}`)).map(({ groupKey }) => groupKey)
  const blockKeys = blockVersions.filter((version) => !known.has(`block:${version.blockKey}@${version.canonicalHash}`)).map(({ blockKey }) => blockKey)
  for (const key of new Set(groupKeys)) await assertFieldsAuthorized(context, 'manageDefinitions', groupDefinitionRef(key))
  for (const key of new Set(blockKeys)) await assertFieldsAuthorized(context, 'manageDefinitions', blockDefinitionRef(key))
}
