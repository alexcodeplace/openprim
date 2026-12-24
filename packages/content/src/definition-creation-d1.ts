import { sql, type SQLWrapper } from 'drizzle-orm'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import type { D1BatchItem, D1Client, D1PreparedContribution } from '@openprim/db/sqlite/d1'
import type { Actor } from '@openprim/util/actor'
import type { ContentDefinitionAuthorization, ContentDefinitionEvent } from './definition-lifecycle.js'
import {
  ContentDefinitionError,
  planCreateContentType,
  type CodeContentType,
  type ContentDefinitionCreation,
  type ContentTypeDefinition,
  type ResolvedContentType,
} from './registry.js'
import {
  planCreateContentStatus,
  type CodeContentStatus,
  type ContentStatusDefinition,
  type ResolvedContentStatus,
} from './status.js'

type PreparationDb = Pick<D1Client, 'execute' | 'prepare'>
type PreparedDb = Pick<D1Client, 'prepare'>

export interface ContentDefinitionD1CreationDependencies {
  /** Authorize before registry or receipt reads and fence every mutable policy fact in the batch. */
  authorize(
    db: PreparationDb,
    actor: Actor,
    action: 'createType' | 'createStatus',
    key: string,
  ): Promise<{ policyVersion: string; items: readonly [D1BatchItem, ...D1BatchItem[]] }>
  prepareAudit(db: PreparedDb, event: ContentDefinitionEvent): D1BatchItem
  prepareOutbox(db: PreparedDb, event: ContentDefinitionEvent): D1BatchItem
}

const dialect = new SQLiteSyncDialect()
const encoder = new TextEncoder()

function checkBounds(statement: SQLWrapper): void {
  const query = dialect.sqlToQuery(statement.getSQL())
  if (query.params.length > 100 || encoder.encode(query.sql).byteLength > 100_000 ||
    query.params.some(value => typeof value === 'string' && encoder.encode(value).byteLength > 1_000_000)) {
    throw new ContentDefinitionError('invalid-definition', 'definition creation exceeds a D1 statement limit')
  }
}

async function prepareCreation<T>(
  db: PreparationDb,
  deps: ContentDefinitionD1CreationDependencies,
  planCreation: (reader: PreparationDb, auth: ContentDefinitionAuthorization) => Promise<ContentDefinitionCreation<T>>,
): Promise<D1PreparedContribution<T>> {
  const prepared: PreparedDb = Object.freeze({
    prepare<Row>(statement: SQLWrapper): D1BatchItem<Row> {
      checkBounds(statement)
      return db.prepare<Row>(statement)
    },
  })
  const reader: PreparationDb = Object.freeze({
    ...prepared,
    execute<Row extends Record<string, unknown>>(statement: SQLWrapper): Promise<readonly Row[]> {
      checkBounds(statement)
      return db.execute<Row>(statement)
    },
  })
  let authority: readonly D1BatchItem[] = []
  const plan = await planCreation(reader, {
    async assert(_db, actor, action, key) {
      if ((action !== 'createType' && action !== 'createStatus') || key === undefined) {
        throw new ContentDefinitionError('authorization-drift', 'definition creation authority is unavailable')
      }
      const current = await deps.authorize(reader, actor, action, key)
      if (!current?.policyVersion || !Array.isArray(current.items) || current.items.length === 0) {
        throw new ContentDefinitionError('authorization-drift', 'definition creation authority is unavailable')
      }
      authority = current.items
      return { policyVersion: current.policyVersion }
    },
  })
  const guard = prepared.prepare(sql`SELECT CASE WHEN (${plan.condition}) THEN 1 ELSE json_extract('not-json', '$') END AS ok`)
  if (1 + authority.length + (plan.mutation ? plan.mutation.statements.length + 2 : 0) > 50) {
    throw new ContentDefinitionError('invalid-definition', 'definition creation exceeds the D1 batch limit')
  }
  const items: [D1BatchItem, ...D1BatchItem[]] = [guard, ...authority]
  if (plan.mutation) {
    const event = Object.freeze(plan.mutation.event)
    items.push(...plan.mutation.statements.map(statement => prepared.prepare(statement)),
      deps.prepareAudit(prepared, event), deps.prepareOutbox(prepared, event))
  }
  return Object.freeze({ items: Object.freeze(items), result: plan.result })
}

export function prepareCreateContentTypeD1(
  db: PreparationDb,
  actor: Actor,
  input: { definition: ContentTypeDefinition; operationId: string },
  deps: ContentDefinitionD1CreationDependencies,
  opts: { codeTypes?: readonly CodeContentType[] } = {},
): Promise<D1PreparedContribution<ResolvedContentType>> {
  return prepareCreation(db, deps, (reader, auth) => planCreateContentType(reader, actor, input, auth, opts))
}

export function prepareCreateContentStatusD1(
  db: PreparationDb,
  actor: Actor,
  input: { definition: ContentStatusDefinition; operationId: string },
  deps: ContentDefinitionD1CreationDependencies,
  opts: { codeStatuses?: readonly CodeContentStatus[] } = {},
): Promise<D1PreparedContribution<ResolvedContentStatus>> {
  return prepareCreation(db, deps, (reader, auth) => planCreateContentStatus(reader, actor, input, auth, opts))
}
