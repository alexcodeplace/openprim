import { sql, type SQLWrapper } from 'drizzle-orm'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import type { D1BatchItem, D1Client, D1PreparedContribution } from '@openprim/db/sqlite/d1'
import type { ContentPrincipal } from './authz.js'
import {
  definitionImpactInsert,
  definitionImpactResult,
  type ContentDefinitionAuthorization,
  type ContentDefinitionEvent,
  type ContentDefinitionImpact,
  type StoredImpactPlan,
} from './definition-lifecycle.js'
import { canonicalContentMigrationHash } from './canonical-hash.js'
import { ContentDefinitionError, type ContentDefinitionExecutor } from './registry.js'

export type D1DefinitionDb = Pick<D1Client, 'prepare' | 'execute'>
type Prepare = Pick<D1Client, 'prepare'>

export interface ContentDefinitionD1ChangeDependencies {
  authorize(db: D1DefinitionDb, principal: ContentPrincipal, key?: string): Promise<{
    policyVersion: string
    items: readonly [D1BatchItem, ...D1BatchItem[]]
  }>
  prepareAudit(db: Prepare, event: ContentDefinitionEvent): D1BatchItem
  prepareOutbox(db: Prepare, event: ContentDefinitionEvent): D1BatchItem
}

const dialect = new SQLiteSyncDialect()
const encoder = new TextEncoder()
const maxEvidenceRows = 15_000

function assertStatementBounds(statement: SQLWrapper): void {
  const query = dialect.sqlToQuery(statement.getSQL())
  if (query.params.length > 100 || encoder.encode(query.sql).byteLength > 100_000 ||
      query.params.some(value => typeof value === 'string' && encoder.encode(value).byteLength > 1_000_000)) {
    throw new ContentDefinitionError('unsupported-capability', 'definition evidence exceeds a D1 statement limit')
  }
}

function definitionEvidenceGuard(statement: SQLWrapper, rows: readonly Record<string, unknown>[]) {
  const [first] = rows
  if (!first) {
    return sql`SELECT CASE WHEN NOT EXISTS (${statement}) THEN 1 ELSE json_extract('definition evidence changed', '$') END AS ok`
  }
  const names = Object.keys(first)
  const columns = sql.join(names.map(name => sql.identifier(name)), sql`, `)
  const projection = sql.join(names.map((_, index) => sql`json_extract(value, ${sql.raw(`'$[${index}]'`)})`), sql`, `)
  const rowsJson = JSON.stringify(rows.map(row => names.map(column => row[column])))
  return sql`WITH observed AS (${statement}), expected (${columns}) AS
    (SELECT ${projection} FROM json_each(${rowsJson}))
    SELECT CASE WHEN (SELECT COUNT(*) FROM observed) = (SELECT COUNT(*) FROM expected)
      AND NOT EXISTS (SELECT ${columns}, COUNT(*) FROM observed GROUP BY ${columns}
        EXCEPT SELECT ${columns}, COUNT(*) FROM expected GROUP BY ${columns})
      THEN 1 ELSE json_extract('definition evidence changed', '$') END AS ok`
}

export function definitionD1Reads(db: D1DefinitionDb, deps: ContentDefinitionD1ChangeDependencies) {
  const guards: D1BatchItem[] = []
  const authorityGuards = new Set<D1BatchItem>()
  const prepared: Prepare = Object.freeze({
    prepare<Row>(statement: SQLWrapper): D1BatchItem<Row> {
      assertStatementBounds(statement)
      return db.prepare<Row>(statement)
    },
  })
  const hostDb: D1DefinitionDb = Object.freeze({
    ...prepared,
    execute<Row extends Record<string, unknown>>(statement: SQLWrapper): Promise<readonly Row[]> {
      const read = sql`SELECT * FROM (${statement})`
      assertStatementBounds(read)
      return db.execute<Row>(read)
    },
  })
  const reader: ContentDefinitionExecutor = {
    async execute<Row extends Record<string, unknown>>(statement: SQLWrapper): Promise<readonly Row[]> {
      const limited = sql`SELECT * FROM (${statement}) LIMIT ${maxEvidenceRows + 1}`
      const rows = await hostDb.execute<Row>(limited)
      if (rows.length > maxEvidenceRows) {
        throw new ContentDefinitionError('unsupported-capability', 'definition evidence exceeds the D1 row limit')
      }
      guards.push(prepared.prepare(definitionEvidenceGuard(statement, rows)))
      return rows
    },
  }
  const authorization: ContentDefinitionAuthorization = {
    async assert(_reader, principal, _action, key) {
      const authority = await deps.authorize(hostDb, principal, key)
      if (!authority?.policyVersion || !Array.isArray(authority.items) || authority.items.length === 0) {
        throw new ContentDefinitionError('authorization-drift', 'definition change authority is unavailable')
      }
      for (const item of authority.items) {
        if (!authorityGuards.has(item)) guards.push(item)
        authorityGuards.add(item)
      }
      return { policyVersion: authority.policyVersion }
    },
  }
  return { guards, prepared, reader, authorization }
}

export function definitionD1Contribution<Result>(items: D1BatchItem[], result: Result): D1PreparedContribution<Result> {
  const [first, ...rest] = items
  if (!first || items.length > 50) throw new ContentDefinitionError('unsupported-capability', 'definition change exceeds the D1 batch limit')
  return Object.freeze({ items: Object.freeze([first, ...rest] as const), result })
}

export function prepareDefinitionMutationD1<Result>(
  evidence: ReturnType<typeof definitionD1Reads>,
  deps: ContentDefinitionD1ChangeDependencies,
  plan: { result: Result; mutation?: { statements: readonly SQLWrapper[]; event: ContentDefinitionEvent } },
): D1PreparedContribution<Result> {
  if (plan.mutation) {
    const event = Object.freeze(plan.mutation.event)
    const { guards, prepared } = evidence
    guards.push(...plan.mutation.statements.map(statement => prepared.prepare(statement)),
      deps.prepareAudit(prepared, event), deps.prepareOutbox(prepared, event))
  }
  return definitionD1Contribution(evidence.guards, plan.result)
}

export async function prepareDefinitionImpactD1(
  evidence: ReturnType<typeof definitionD1Reads>,
  plan: StoredImpactPlan,
): Promise<D1PreparedContribution<ContentDefinitionImpact>> {
  const token = await canonicalContentMigrationHash(plan)
  const operationId = `impact:${token}`
  const [existing] = await evidence.reader.execute<{
    kind: string; state: string; definitionKind: string; definitionKey: string; definitionRevision: number; payload: unknown
  }>(sql`SELECT kind, state, definition_kind AS "definitionKind", definition_key AS "definitionKey",
    definition_revision AS "definitionRevision", payload FROM content_lifecycle_journal WHERE operation_id = ${operationId}`)
  if (existing) {
    let storedToken: string | undefined
    try {
      if (typeof existing.payload === 'string') storedToken = await canonicalContentMigrationHash(JSON.parse(existing.payload))
    } catch {
      throw new ContentDefinitionError('stale-impact', 'stored definition impact evidence is invalid')
    }
    if (existing.kind !== 'definition-impact' || existing.state !== 'prepared' || storedToken !== token ||
        existing.definitionKind !== plan.definitionKind || existing.definitionKey !== plan.key ||
        existing.definitionRevision !== plan.expectedVersion) {
      throw new ContentDefinitionError('stale-impact', 'stored definition impact evidence is invalid')
    }
  } else {
    evidence.guards.push(evidence.prepared.prepare(definitionImpactInsert(plan, operationId)))
  }
  return definitionD1Contribution(evidence.guards, definitionImpactResult(plan, token))
}
