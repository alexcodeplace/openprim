import { drizzle } from 'drizzle-orm/d1'
import type { DrizzleD1Database } from 'drizzle-orm/d1'
import { sql, type Logger, type SQLWrapper } from 'drizzle-orm'
import { logBatch } from '../batch-log.js'
import type { Querier } from '../index.js'
import type { Executes } from '../transaction.js'
import type { Schema } from './types.js'

/** D1Database binding from the Workers runtime; hosts provide its concrete type. */
export type D1Binding = unknown

export interface D1Options {
  /** Drizzle's query logger; a batch is reported as one query. It also receives the bound parameter values. */
  logger?: Logger | undefined
}

/** A D1 statement prepared by this client for one atomic binding batch. */
export interface D1BatchItem<Row = unknown> {
  /** Compile-time result shape; runtime query bytes remain private to the client. */
  readonly _: { readonly result: readonly Row[] }
}

export type D1BatchResult<T extends readonly D1BatchItem[]> = {
  readonly [K in keyof T]: T[K] extends D1BatchItem<infer Row> ? Row[] : never
}

/** Package-owned execution plan contributed to one host-owned D1 atomic batch. */
export interface D1PreparedContribution<Result, Item extends D1BatchItem = D1BatchItem> {
  readonly items: readonly [Item, ...Item[]]
  /** Valid only after the host-owned batch commits successfully. */
  readonly result: Result
}

/** Structural error so callers do not depend on a provider exception instance. */
export class D1BatchError extends Error {
  readonly code = 'd1-batch'

  constructor(readonly detail: string) {
    super(`D1 atomic batch failed: ${detail}`)
    this.name = 'D1BatchError'
  }
}

/**
 * Batch guard for optimistic writes. Place this immediately after a D1 UPDATE/DELETE
 * whose affected-row count must match exactly. A mismatch deliberately raises a
 * SQLite JSON error, which aborts and rolls back the whole binding batch.
 */
export function d1AssertPreviousChanges(expected = 1): SQLWrapper {
  if (!Number.isSafeInteger(expected) || expected < 0) {
    throw new D1BatchError('expected change count must be a non-negative safe integer')
  }
  return sql`SELECT CASE WHEN changes() = ${sql.raw(String(expected))} THEN 1 ELSE json_extract('not-json', '$') END AS ok`
}

export function isD1BatchError(error: unknown): error is D1BatchError {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { code?: unknown; detail?: unknown }
  return candidate.code === 'd1-batch' && typeof candidate.detail === 'string'
}

export type D1Client<S extends Schema = Record<string, never>> =
  Omit<DrizzleD1Database<S>, 'transaction' | 'execute' | 'batch'> & Executes & {
    prepare<Row = unknown>(query: SQLWrapper): D1BatchItem<Row>
    batch<T extends readonly [D1BatchItem, ...D1BatchItem[]]>(items: T): Promise<D1BatchResult<T>>
  }

/** A PostgreSQL client or transaction, or a D1 client. For packages whose queries mean the same on both. */
export type PortableQuerier<S extends Schema = Record<string, never>> = Querier<S> | D1Client<S>

/**
 * Creates D1's truthful capability surface: ordinary queries plus one-shot atomic batches.
 * D1 has no interactive callback transaction API.
 */
export function d1(binding: D1Binding, schema?: undefined, opts?: D1Options): D1Client
export function d1<S extends Schema>(binding: D1Binding, schema?: S, opts?: D1Options): D1Client<S>
export function d1<S extends Schema>(binding: D1Binding, schema?: S, opts: D1Options = {}): D1Client<S> {
  const db = drizzle(binding as Parameters<typeof drizzle>[0], { schema, logger: opts.logger })
  type BuiltQuery = { readonly sql: string; readonly params: readonly unknown[] }
  type NativePrepared = { bind(...params: unknown[]): NativePrepared }
  type NativeBatchResult = { readonly results?: readonly unknown[] }
  type NativeBinding = {
    prepare(query: string): NativePrepared
    batch(items: readonly NativePrepared[]): Promise<readonly NativeBatchResult[]>
  }
  const native = binding as NativeBinding
  const prepared = new WeakMap<object, BuiltQuery>()
  const client = Object.assign(db, {
    execute: <Row extends Record<string, unknown> = Record<string, unknown>>(query: SQLWrapper | string) =>
      db.all(query) as Promise<readonly Row[]>,
    prepare: <Row = unknown>(query: SQLWrapper) => {
      const raw = db.all(query) as unknown as { getQuery(): BuiltQuery }
      const item = Object.freeze({}) as D1BatchItem<Row>
      prepared.set(item as object, raw.getQuery())
      return item
    },
    batch: async <T extends readonly [D1BatchItem, ...D1BatchItem[]]>(items: T): Promise<D1BatchResult<T>> => {
      if (items.length === 0) throw new D1BatchError('batch must contain at least one prepared statement')
      try {
        const queries = items.map((item) => {
          const query = prepared.get(item as object)
          if (!query) throw new D1BatchError('batch item was not prepared by this D1 client')
          return query
        })
        const statements = queries.map((query) => native.prepare(query.sql).bind(...query.params))
        if (opts.logger !== undefined) logBatch(opts.logger, queries)
        const result = await native.batch(statements)
        if (result.length !== items.length) throw new D1BatchError('binding returned an invalid batch result length')
        return result.map((entry) => [...(entry.results ?? [])]) as D1BatchResult<T>
      } catch (error) {
        if (isD1BatchError(error)) throw error
        const detail = error instanceof Error ? error.message : 'binding rejected batch'
        throw new D1BatchError(detail)
      }
    },
  })
  return new Proxy(client, {
    get(target, property, receiver) {
      if (property === 'transaction') return undefined
      return Reflect.get(target, property, receiver)
    },
    has(target, property) {
      return property === 'transaction' ? false : Reflect.has(target, property)
    },
  }) as D1Client<S>
}

export type { DrizzleD1Database }
