import { sql, type SQL } from 'drizzle-orm'
import type { D1Client } from '@openprim/db/sqlite/d1'
import { authorizeContentAction } from './authz.js'
import type { Actor } from '@openprim/util/actor'
import { canonicalContentMigrationHash } from './canonical-hash.js'
import { resolveContentType, resolveContentTypes, type ContentDefinitionExecutor, type ResolvedContentType } from './registry.js'
import { resolveContentStatus, resolveContentStatuses, type ResolvedContentStatus } from './status.js'
import { finishedImport } from './rows.js'
import { assertActiveContentTransaction, type ContentTransaction } from './schema.js'
import { UUID_RE, type ContentVisibility } from './model.js'

export const CONTENT_HIERARCHY_MAX_DEPTH = 1_000

export class ContentHierarchyError extends Error {
  override readonly name = 'ContentHierarchyError'
  constructor(readonly code: 'invalid-parent' | 'cycle' | 'stale-plan' | 'access-denied', readonly detail: string) {
    super(`content hierarchy ${code}: ${detail}`)
  }
}

interface HierarchyRow extends Record<string, unknown> {
  id: string
  type: string
  status: string
  visibility: ContentVisibility
  author: string
  parentId: string | null
  updatedAt: string | Date
  deletedAt: string | Date | null
  typeDefinitionRevision: number | string
  statusDefinitionRevision: number | string
}

function date(value: string | Date): Date {
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  if (Number.isNaN(parsed.getTime())) throw new ContentHierarchyError('stale-plan', 'stored entry version is invalid')
  return parsed
}

async function row(tx: ContentDefinitionExecutor, id: string, lock = false): Promise<HierarchyRow | undefined> {
  const rows = await tx.execute<HierarchyRow>(sql`SELECT id, type, status, visibility, author,
    parent_id AS "parentId", updated_at AS "updatedAt", deleted_at AS "deletedAt",
    type_definition_revision AS "typeDefinitionRevision", status_definition_revision AS "statusDefinitionRevision"
    FROM content_entries WHERE id = ${id} AND ${finishedImport('content_entries')} ${lock ? sql`FOR SHARE` : sql.empty()}`)
  return rows[0]
}

export async function validateContentParent(
  tx: ContentDefinitionExecutor,
  input: { entryId?: string; type: ResolvedContentType; parentId: string | null },
): Promise<void> {
  assertActiveContentTransaction(tx as ContentTransaction)
  if (input.parentId === null) return
  if (!input.type.hierarchical) throw new ContentHierarchyError('invalid-parent', 'flat content types cannot have parents')
  const parent = UUID_RE.test(input.parentId) ? await row(tx, input.parentId, true) : undefined
  if (!parent || parent.deletedAt !== null || parent.type !== input.type.key) {
    throw new ContentHierarchyError('invalid-parent', 'parent is unavailable or belongs to another type')
  }
  const seen = new Set<string>()
  let current: HierarchyRow | undefined = parent
  for (let depth = 0; current; depth++) {
    if (depth > CONTENT_HIERARCHY_MAX_DEPTH) throw new ContentHierarchyError('cycle', 'hierarchy exceeds the maximum supported depth')
    if (input.entryId && current.id === input.entryId) throw new ContentHierarchyError('cycle', 'parent would create a cycle')
    if (seen.has(current.id)) throw new ContentHierarchyError('cycle', 'existing hierarchy contains a cycle')
    seen.add(current.id)
    if (current.parentId === null) break
    current = await row(tx, current.parentId, true)
    if (!current) throw new ContentHierarchyError('invalid-parent', 'ancestor chain is incomplete')
    if (current.type !== input.type.key || current.deletedAt !== null) {
      throw new ContentHierarchyError('invalid-parent', 'ancestor chain leaves the active type hierarchy')
    }
  }
}

export interface ContentPermanentDeleteItem { readonly id: string; readonly expectedUpdatedAt: Date }
export interface ContentPermanentDeletePlan {
  readonly token: string
  readonly selected: readonly ContentPermanentDeleteItem[]
  readonly reparent: readonly { childId: string; fromParentId: string; toParentId: string | null; expectedUpdatedAt: Date }[]
  readonly corpusVersion: string
  readonly authorizationVersion: string
}

async function authorizeDeleteRow(tx: ContentDefinitionExecutor, actor: Actor, candidate: HierarchyRow): Promise<void> {
  try {
    const [type, status] = await Promise.all([resolveContentType(tx, candidate.type), resolveContentStatus(tx, candidate.status)])
    if (Number(candidate.typeDefinitionRevision) !== type.revision || Number(candidate.statusDefinitionRevision) !== status.revision) throw new Error('definition revision mismatch')
    authorizeContentAction({ actor, type, status, operation: 'delete', entry: candidate })
  } catch {
    throw new ContentHierarchyError('access-denied', 'selected content is unavailable')
  }
}

async function authorizeEditRow(tx: ContentDefinitionExecutor, actor: Actor, candidate: HierarchyRow): Promise<void> {
  try {
    const [type, status] = await Promise.all([resolveContentType(tx, candidate.type), resolveContentStatus(tx, candidate.status)])
    if (Number(candidate.typeDefinitionRevision) !== type.revision || Number(candidate.statusDefinitionRevision) !== status.revision) throw new Error('definition revision mismatch')
    authorizeContentAction({ actor, type, status, operation: 'edit', entry: candidate })
  } catch {
    throw new ContentHierarchyError('access-denied', 'selected content is unavailable')
  }
}

export async function preparePermanentContentDelete(
  tx: ContentTransaction,
  items: readonly ContentPermanentDeleteItem[],
  actor: Actor,
): Promise<ContentPermanentDeletePlan> {
  assertActiveContentTransaction(tx)
  if (!Array.isArray(items) || items.length === 0 || items.length > 500) {
    throw new ContentHierarchyError('stale-plan', 'delete selection must contain 1..500 entries')
  }
  const ids = new Set<string>()
  const selectedRows = new Map<string, HierarchyRow>()
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !item.id || !(item.expectedUpdatedAt instanceof Date) || Number.isNaN(item.expectedUpdatedAt.getTime()) || ids.has(item.id)) {
      throw new ContentHierarchyError('stale-plan', 'delete selection is malformed or duplicated')
    }
    ids.add(item.id)
    const candidate = await row(tx, item.id)
    if (!candidate || candidate.deletedAt !== null || date(candidate.updatedAt).getTime() !== item.expectedUpdatedAt.getTime()) {
      throw new ContentHierarchyError('access-denied', 'selected content is unavailable')
    }
    await authorizeDeleteRow(tx, actor, candidate)
    selectedRows.set(item.id, candidate)
  }

  const reparent: Array<{ childId: string; fromParentId: string; toParentId: string | null; expectedUpdatedAt: Date }> = []
  const selectedSorted = [...selectedRows.values()].sort((a, b) => a.id.localeCompare(b.id))
  for (const parent of selectedSorted) {
    const children = await tx.execute<HierarchyRow>(sql`SELECT id, type, status, visibility, author,
      parent_id AS "parentId", updated_at AS "updatedAt", deleted_at AS "deletedAt",
    type_definition_revision AS "typeDefinitionRevision", status_definition_revision AS "statusDefinitionRevision"
      FROM content_entries WHERE parent_id = ${parent.id} ORDER BY id`)
    for (const child of children) {
      if (ids.has(child.id) || child.deletedAt !== null) continue
      let targetId = parent.parentId
      const ancestorSeen = new Set<string>()
      while (targetId !== null && ids.has(targetId)) {
        if (ancestorSeen.has(targetId)) throw new ContentHierarchyError('cycle', 'selected hierarchy contains a cycle')
        ancestorSeen.add(targetId)
        const ancestor = selectedRows.get(targetId) ?? await row(tx, targetId)
        if (!ancestor) throw new ContentHierarchyError('stale-plan', 'selected ancestor disappeared')
        targetId = ancestor.parentId
      }
      await authorizeEditRow(tx, actor, child)
      reparent.push({ childId: child.id, fromParentId: parent.id, toParentId: targetId, expectedUpdatedAt: date(child.updatedAt) })
    }
  }

  reparent.sort((a, b) => a.childId.localeCompare(b.childId))
  const selected = [...items].sort((a, b) => a.id.localeCompare(b.id)).map((item) => Object.freeze({ id: item.id, expectedUpdatedAt: new Date(item.expectedUpdatedAt) }))
  const corpusVersion = await canonicalContentMigrationHash({
    selected: selected.map((item) => ({ id: item.id, updatedAt: item.expectedUpdatedAt.toISOString(), parentId: selectedRows.get(item.id)?.parentId ?? null })),
    reparent: reparent.map((item) => ({ ...item, expectedUpdatedAt: item.expectedUpdatedAt.toISOString() })),
  })
  const authorizationVersion = await canonicalContentMigrationHash({ id: actor.userId, tenant: actor.tenantId ?? null })
  const token = await canonicalContentMigrationHash({ corpusVersion, authorizationVersion, selected: selected.map((item) => ({ id: item.id, expectedUpdatedAt: item.expectedUpdatedAt.toISOString() })), reparent: reparent.map((item) => ({ ...item, expectedUpdatedAt: item.expectedUpdatedAt.toISOString() })) })
  return Object.freeze({ token, selected: Object.freeze(selected), reparent: Object.freeze(reparent.map((item) => Object.freeze({ ...item }))), corpusVersion, authorizationVersion })
}

const D1_DELETE_SELECTION_LIMIT = 100
const D1_HIERARCHY_LIMIT = 500
const hierarchyUnavailable = 'selected content is unavailable'

interface D1HierarchyRow extends HierarchyRow {
  evidence: string
}

export interface D1DefinitionPin {
  kind: 'type' | 'status'
  key: string
  revision: number
  version: number
  canonicalHash: string
  active: boolean
}

export function d1ContentDefinitionGuard(pins: readonly D1DefinitionPin[]): SQL {
  return sql`NOT EXISTS (
    SELECT json_extract(value, '$.kind'), json_extract(value, '$.key'), json_extract(value, '$.version'),
      json_extract(value, '$.revision'), json_extract(value, '$.canonicalHash'), json_extract(value, '$.active')
    FROM json_each(${JSON.stringify(pins)})
    EXCEPT SELECT * FROM (
      SELECT 'type' AS kind, key, version, current_revision, canonical_hash, active FROM content_type_definitions
      UNION ALL
      SELECT 'status', key, version, current_revision, canonical_hash, active FROM content_status_definitions
    )
  )`
}

function d1HierarchySql(selected: readonly ContentPermanentDeleteItem[]): SQL {
  const selectedIds = JSON.stringify(selected.map((item) => item.id))
  return sql`WITH RECURSIVE selected(id) AS (SELECT value FROM json_each(${selectedIds})),
    ancestors(id) AS (
      SELECT parent_id FROM content_entries WHERE id IN (SELECT id FROM selected) AND parent_id IS NOT NULL
      UNION
      SELECT content_entries.parent_id FROM content_entries INNER JOIN ancestors ON content_entries.id = ancestors.id
        WHERE content_entries.parent_id IS NOT NULL LIMIT ${D1_HIERARCHY_LIMIT + 1}
    ), hierarchy AS (
      SELECT id, type, status, visibility, author, parent_id AS "parentId", updated_at AS "updatedAt",
        deleted_at AS "deletedAt", type_definition_revision AS "typeDefinitionRevision",
        status_definition_revision AS "statusDefinitionRevision",
        json_array(id, type, status, visibility, author, parent_id, updated_at, deleted_at,
          type_definition_revision, status_definition_revision) AS evidence
      FROM content_entries
      WHERE id IN (SELECT id FROM selected) OR id IN (SELECT id FROM ancestors)
        OR (parent_id IN (SELECT id FROM selected) AND deleted_at IS NULL)
      ORDER BY id LIMIT ${D1_HIERARCHY_LIMIT + 1}
    )`
}

function d1DeleteSelection(items: readonly ContentPermanentDeleteItem[]): readonly ContentPermanentDeleteItem[] {
  if (!Array.isArray(items) || items.length === 0 || items.length > D1_DELETE_SELECTION_LIMIT) {
    throw new ContentHierarchyError('stale-plan', `delete selection must contain 1..${D1_DELETE_SELECTION_LIMIT} entries`)
  }
  const seen = new Set<string>()
  const selected = items.map((item) => {
    if (!item || typeof item.id !== 'string' || item.id.length === 0 || item.id.length > 256
      || seen.has(item.id) || !(item.expectedUpdatedAt instanceof Date) || Number.isNaN(item.expectedUpdatedAt.getTime())) {
      throw new ContentHierarchyError('stale-plan', 'delete selection is malformed or duplicated')
    }
    seen.add(item.id)
    return Object.freeze({ id: item.id, expectedUpdatedAt: new Date(item.expectedUpdatedAt.getTime()) })
  })
  return Object.freeze(selected.sort((left, right) => left.id.localeCompare(right.id)))
}

export interface D1PermanentDeleteEvidence {
  readonly plan: ContentPermanentDeletePlan
  readonly guard: SQL
  readonly types: ReadonlyMap<string, ResolvedContentType>
  readonly statuses: ReadonlyMap<string, ResolvedContentStatus>
}

/** Internal state shared with the D1 mutation contribution in lifecycle.ts. */
export async function readD1PermanentDeleteEvidence(
  db: Pick<D1Client, 'execute'>,
  items: readonly ContentPermanentDeleteItem[],
  actor: Actor,
): Promise<D1PermanentDeleteEvidence> {
  const selected = d1DeleteSelection(items)
  const scope = d1HierarchySql(selected)
  const hierarchy = await db.execute<D1HierarchyRow>(sql`${scope} SELECT * FROM hierarchy ORDER BY id`)
  if (hierarchy.length > D1_HIERARCHY_LIMIT) throw new ContentHierarchyError('access-denied', hierarchyUnavailable)
  const byId = new Map(hierarchy.map((row) => [row.id, row]))
  const selectedIds = new Set(selected.map((row) => row.id))

  const [types, statuses] = await Promise.all([resolveContentTypes(db), resolveContentStatuses(db)])
  const byType = new Map(types.map((type) => [type.key, type]))
  const byStatus = new Map(statuses.map((status) => [status.key, status]))
  const pins = new Map<string, D1DefinitionPin>()
  function pin(kind: D1DefinitionPin['kind'], definition: ResolvedContentType | ResolvedContentStatus): void {
    const { key, version, revision, canonicalHash, active } = definition
    pins.set(`${kind}:${key}`, { kind, key, version, revision, canonicalHash, active })
  }
  function check(row: D1HierarchyRow, operation: 'delete' | 'edit'): void {
    try {
      const type = byType.get(row.type)
      const status = byStatus.get(row.status)
      if (!type || !status
        || type.revision !== Number(row.typeDefinitionRevision)
        || status.revision !== Number(row.statusDefinitionRevision)) {
        throw new Error('definition revision mismatch')
      }
      authorizeContentAction({ actor, type, status, operation, entry: row })
      pin('type', type)
      pin('status', status)
    } catch {
      throw new ContentHierarchyError('access-denied', hierarchyUnavailable)
    }
  }
  for (const item of selected) {
    const row = byId.get(item.id)
    if (!row || row.deletedAt !== null || date(row.updatedAt).getTime() !== item.expectedUpdatedAt.getTime()) {
      throw new ContentHierarchyError('access-denied', hierarchyUnavailable)
    }
    check(row, 'delete')
  }

  const survivingParent = new Map<string, string | null>()
  for (const { id } of selected) {
    const parent = byId.get(id)!
    const seen = new Set([id])
    let nearest: string | null = null
    let cursor = parent.parentId
    while (cursor !== null) {
      if (seen.has(cursor)) throw new ContentHierarchyError('cycle', 'selected hierarchy contains a cycle')
      seen.add(cursor)
      const ancestor = byId.get(cursor)
      if (!ancestor || ancestor.deletedAt !== null || ancestor.type !== parent.type) {
        throw new ContentHierarchyError('access-denied', hierarchyUnavailable)
      }
      if (!selectedIds.has(cursor) && nearest === null) nearest = cursor
      cursor = ancestor.parentId
    }
    survivingParent.set(id, nearest)
  }
  const reparent: ContentPermanentDeletePlan['reparent'] = Object.freeze(hierarchy
    .filter((row) => !selectedIds.has(row.id) && row.deletedAt === null && row.parentId !== null && selectedIds.has(row.parentId))
    .map((row) => {
      check(row, 'edit')
      const fromParentId = row.parentId!
      if (row.type !== byId.get(fromParentId)?.type) throw new ContentHierarchyError('access-denied', hierarchyUnavailable)
      return Object.freeze({
        childId: row.id,
        fromParentId,
        toParentId: survivingParent.get(fromParentId) ?? null,
        expectedUpdatedAt: date(row.updatedAt),
      })
    }))

  const definitionPins = [...pins.values()].sort((left, right) => left.kind.localeCompare(right.kind) || left.key.localeCompare(right.key))
  const evidence = hierarchy.map((row) => row.evidence)
  const corpusVersion = await canonicalContentMigrationHash({ hierarchy: evidence, definitions: definitionPins })
  const authorizationVersion = await canonicalContentMigrationHash({
    id: actor.userId,
    tenant: actor.tenantId ?? null,
  })
  const token = await canonicalContentMigrationHash({ corpusVersion, authorizationVersion, selected })
  const guard = sql`${scope},
    expected_rows AS (SELECT value AS evidence FROM json_each(${JSON.stringify(evidence)}))
    SELECT CASE WHEN
      NOT EXISTS (SELECT evidence FROM hierarchy EXCEPT SELECT evidence FROM expected_rows)
      AND NOT EXISTS (SELECT evidence FROM expected_rows EXCEPT SELECT evidence FROM hierarchy)
      AND ${d1ContentDefinitionGuard(definitionPins)}
    THEN 1 ELSE json_extract('not-json', '$') END AS ok`
  return {
    plan: Object.freeze({ token, selected, reparent, corpusVersion, authorizationVersion }),
    guard,
    types: byType,
    statuses: byStatus,
  }
}

/** Read and authorize the bounded hierarchy before preparing a D1 permanent delete. */
export async function preparePermanentContentDeleteD1(
  db: Pick<D1Client, 'execute'>,
  items: readonly ContentPermanentDeleteItem[],
  actor: Actor,
): Promise<ContentPermanentDeletePlan> {
  return (await readD1PermanentDeleteEvidence(db, items, actor)).plan
}
