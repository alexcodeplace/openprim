import { sql } from 'drizzle-orm'
import { CONTENT_HIERARCHY_MAX_DEPTH } from './hierarchy.js'
import { canonicalContentMigrationHash as hash } from './canonical-hash.js'
import { ENTITY_TYPE } from './model.js'
import {
  ContentDefinitionError,
  normalizeContentTypeDefinition,
  resolveContentTypes,
  type CodeContentType,
  type ContentDefinitionExecutor,
  type ResolvedContentType,
} from './registry.js'
import { compileContentRoutes, ContentRouteError } from './routes.js'
import { readRows } from './rows.js'
import { normalizeContentStatusDefinition, resolveContentStatuses, type CodeContentStatus } from './status.js'

export interface ContentTypeReassignmentCompatibility {
  /** Prove host-owned routes and sibling storage through this guarded read capability. */
  verify(db: ContentDefinitionExecutor, scope: Readonly<{
    source: ResolvedContentType
    target: ResolvedContentType
    entryCount: number
  }>): Promise<string>
}

export interface TypeReassignmentOptions {
  readonly codeTypes?: readonly CodeContentType[]
  readonly codeStatuses?: readonly CodeContentStatus[]
  readonly reassignment?: ContentTypeReassignmentCompatibility
}

interface Entry extends Record<string, unknown> {
  id: string
  slug: string
  parentId: string | null
  deletedAt: string | Date | null
  updatedAt: string | Date
  status: string
  statusRevision: number | string
  importState: string | null
  hostSessionId: string | null
}

function incompatible(reason: string): never {
  throw new ContentDefinitionError('strategy-conflict', reason)
}

function permissions(type: ResolvedContentType) {
  const { manageType: _manage, migrateAll: _migrate, ...permissions } = type.capabilities
  return permissions
}

function parse(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value
}

function entryPaths(entries: readonly Entry[], hierarchical: boolean): ReadonlyMap<string, readonly string[]> {
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const paths = new Map<string, readonly string[]>()
  for (const entry of entries) {
    if (paths.has(entry.id)) continue
    const walk: Entry[] = [entry]
    const seen = new Set<string>([entry.id])
    let parentId = entry.parentId
    let path: readonly string[] = []
    while (parentId !== null) {
      const parent = byId.get(parentId)
      if (!hierarchical || !parent || parent.deletedAt !== null || seen.has(parentId) || walk.length > CONTENT_HIERARCHY_MAX_DEPTH) {
        incompatible('reassignment would leave an invalid content hierarchy')
      }
      const cached = paths.get(parentId)
      if (cached) {
        path = cached
        break
      }
      seen.add(parentId)
      walk.push(parent)
      parentId = parent.parentId
    }
    for (const item of walk.reverse()) {
      path = [...path, item.slug]
      if (path.length > CONTENT_HIERARCHY_MAX_DEPTH + 1) incompatible('reassignment hierarchy exceeds the supported depth')
      paths.set(item.id, path)
    }
  }
  return paths
}

export async function planTypeReassignment(
  db: ContentDefinitionExecutor,
  source: ResolvedContentType,
  targetKey: string,
  opts: TypeReassignmentOptions,
) {
  const types = await resolveContentTypes(db, opts)
  const target = types.find(type => type.key === targetKey)
  if (!target?.active || source.key === target.key) incompatible('reassignment requires a distinct active destination')
  const routeClass = (type: ResolvedContentType) => [type.public, type.publiclyQueryable, type.excludeFromSearch,
    type.rewrite !== false, type.queryVariable !== false, type.hasArchive !== false,
    type.rest === false ? false : [type.rest.revisions, type.rest.autosaves], type.canExport, type.deleteWithAuthor]
  if (await hash(routeClass(source)) !== await hash(routeClass(target)) ||
      await hash(permissions(source)) !== await hash(permissions(target)) ||
      source.supports.some(feature => !target.supports.includes(feature)) || source.defaultTemplateKey !== target.defaultTemplateKey ||
      source.supports.includes('blocks') !== target.supports.includes('blocks') ||
      await hash([source.template ?? null, source.templateLock ?? null]) !== await hash([target.template ?? null, target.templateLock ?? null])) {
    incompatible('reassignment would change access, route classes, supported features, or the default template')
  }

  const entries = await readRows<Entry>(db, sql`SELECT entry.id, entry.slug, entry.parent_id AS "parentId",
    entry.deleted_at AS "deletedAt", entry.updated_at AS "updatedAt", entry.status,
    entry.status_definition_revision AS "statusRevision", entry.host_session_id AS "hostSessionId", journal.state AS "importState"
    FROM content_entries AS entry LEFT JOIN content_import_journal AS journal ON journal.host_session_id = entry.host_session_id
    WHERE entry.type = ${source.key} ORDER BY entry.id`)
  if (entries.some(entry => entry.hostSessionId !== null && entry.importState !== 'published')) {
    incompatible('reassignment scope includes unpublished import data')
  }
  const paths = entryPaths(entries, target.hierarchical)
  try {
    const router = compileContentRoutes(types.filter(type => type.active && type.key !== source.key))
    if (source.publiclyQueryable) {
      for (const path of paths.values()) {
        const route = router.canonical(target.key, path)
        const candidate = router.match(new URL(route.pathname + (route.search ?? ''), 'https://content.invalid'))
        if (candidate?.kind !== 'single' || candidate.typeKey !== target.key) incompatible('reassignment would shadow a destination entry route')
      }
    }
  } catch (error) {
    if (error instanceof ContentRouteError) incompatible('reassignment would conflict with an effective public route')
    throw error
  }

  const obstructions = await readRows(db, sql`SELECT 1 AS conflict FROM content_entries AS other
    JOIN content_entries AS moving ON moving.type = ${source.key}
    WHERE other.type <> ${source.key} AND (other.parent_id = moving.id OR
      (other.type = ${target.key} AND other.slug = moving.slug)) LIMIT 1`)
  const assignments = await readRows<{ entryId: string; termId: string; taxonomy: string | null }>(db, sql`
    SELECT assignment.entity_id AS "entryId", assignment.term_id AS "termId", term.taxonomy
    FROM taxonomy_assignments AS assignment LEFT JOIN taxonomy_terms AS term ON term.id = assignment.term_id
    WHERE assignment.entity_type = ${ENTITY_TYPE} AND assignment.entity_id IN (SELECT CAST(id AS text) FROM content_entries WHERE type = ${source.key})
    ORDER BY assignment.entity_id, assignment.term_id`)
  if (obstructions.length || assignments.some(item => item.taxonomy === null || !target.taxonomies.includes(item.taxonomy))) {
    incompatible('reassignment would collide with destination slugs, hierarchy, or taxonomy assignments')
  }
  const statuses = await resolveContentStatuses(db, opts)
  const versions = await readRows<{ kind: string; key: string; revision: number | string; canonicalHash: string; definition: unknown }>(db, sql`
    SELECT version.definition_kind AS kind, version.definition_key AS key, version.revision,
      version.canonical_hash AS "canonicalHash", version.definition
    FROM content_definition_versions AS version WHERE
      (version.definition_kind = 'type' AND version.definition_key = ${target.key} AND version.revision = ${target.revision})
      OR (version.definition_kind = 'status' AND EXISTS (SELECT 1 FROM content_entries AS moving
        WHERE moving.type = ${source.key} AND moving.status = version.definition_key
          AND moving.status_definition_revision = version.revision))
    ORDER BY version.definition_kind, version.definition_key, version.revision`)
  const targetVersion = versions.find(version => version.kind === 'type')
  const targetHash = await hash(normalizeContentTypeDefinition(target))
  if (!targetVersion || targetVersion.canonicalHash !== targetHash || await hash(parse(targetVersion.definition)) !== targetHash) {
    incompatible('reassignment target lacks its matching immutable type revision')
  }
  const statusByKey = new Map(statuses.map(status => [status.key, status]))
  const immutableStatuses = new Set<string>()
  for (const version of versions) {
    if (version.kind !== 'status') continue
    const status = statusByKey.get(version.key)
    if (!status?.active || status.revision !== Number(version.revision)) continue
    const statusHash = await hash(normalizeContentStatusDefinition(status))
    if (version.canonicalHash === statusHash && await hash(parse(version.definition)) === statusHash) immutableStatuses.add(status.key)
  }
  if (entries.some(entry => !immutableStatuses.has(entry.status) ||
      statusByKey.get(entry.status)?.revision !== Number(entry.statusRevision) ||
      (target.statusKeys && !target.statusKeys.includes(entry.status)))) {
    incompatible('reassignment destination cannot retain all current status pins')
  }
  const custom = [...source.supports, ...target.supports].some(feature => feature === 'customFields' || feature === 'blocks')
  if ((custom || source.publiclyQueryable) && !opts.reassignment) {
    throw new ContentDefinitionError('unsupported-capability', 'reassignment requires host field and route compatibility evidence')
  }
  const sibling = await opts.reassignment?.verify(db, { source, target, entryCount: entries.length })
  if (sibling !== undefined && !/^[a-f0-9]{64}$/.test(sibling)) {
    throw new ContentDefinitionError('unsupported-capability', 'reassignment host evidence is unavailable')
  }
  const evidence = await hash({ targetHash, source: source.canonicalHash, entries, assignments, versions,
    routes: types.map(type => [type.key, type.canonicalHash, type.revision, type.active]), sibling: sibling ?? null })
  let nextTime = Date.now()
  for (const entry of entries) {
    const version = new Date(entry.updatedAt).getTime()
    if (!Number.isFinite(version)) incompatible('reassignment source has an invalid entry version')
    nextTime = Math.max(nextTime, version + 1)
  }
  const updatedAt = new Date(nextTime).toISOString()
  return { evidence, statement: sql`UPDATE content_entries SET type = ${target.key}, type_definition_revision = ${target.revision},
    updated_at = ${updatedAt} WHERE type = ${source.key}` }
}
