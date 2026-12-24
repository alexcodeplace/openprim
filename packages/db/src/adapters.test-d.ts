import type { Executes, Querier, Schema, TransactionalDatabase } from './index.js'
import { lock, supportsPostgresTransactions } from './locking.js'
import { neon } from './postgres/neon.js'
import { createNeonServerlessClient } from './postgres/neon-serverless.js'
import { createPgliteClient } from './postgres/pglite.js'
import { createD1Client, type D1BatchItem, type PortableQuerier } from './sqlite/d1.js'
import { createPostgresJsClient } from './postgres/postgres-js.js'

type S = Record<string, unknown>
type RowShape = { x: number }

// (a) execute gives the rows themselves on every client, with the type that the caller names.
{
  const neonHttp = neon('')
  const every = {
    neonHttp: neonHttp.execute<RowShape>(''),
    neonServerless: createNeonServerlessClient({ connectionString: '' }).execute<RowShape>(''),
    postgresJs: createPostgresJsClient({ connectionString: '' }).execute<RowShape>(''),
    pglite: createPgliteClient().execute<RowShape>(''),
    d1: createD1Client(undefined).execute<RowShape>(''),
    querier: (null as unknown as Querier<S>).execute<RowShape>(''),
    portable: (null as unknown as PortableQuerier<S>).execute<RowShape>(''),
  }
  // Fails for `unknown`, for an object with `rows`, and when the type of the row gets lost.
  const rows: Record<keyof typeof every, PromiseLike<readonly RowShape[]>> = every
  void rows
  // Over HTTP it stays a query of Drizzle, for `batch`.
  const batched: Promise<readonly [readonly RowShape[]]> = neonHttp.batch([neonHttp.execute<RowShape>('')])
  void batched
}

// Every client fits a function that only runs SQL.
const runners: readonly Executes[] = [neon(''), createNeonServerlessClient({ connectionString: '' }), createPostgresJsClient({ connectionString: '' }), createPgliteClient(), createD1Client(undefined)]
void runners

// A client that was asked with `supportsPostgresTransactions` opens transactions that fit `lock`.
async function inTurn<Own extends Schema>(db: Querier<Own>): Promise<void> {
  if (supportsPostgresTransactions(db)) await db.transaction((tx) => lock(tx, 'a'))
}
void inTurn

// (b) concrete-assignable-to-agnostic — swap-survival on consumer params
const q: Querier<S> = neon('')
const neonTx: TransactionalDatabase<S> = neon('')
const neonServerlessTx: TransactionalDatabase<S> = createNeonServerlessClient({ connectionString: '' })
const postgresJsTx: TransactionalDatabase<S> = createPostgresJsClient({ connectionString: '' })
const pgliteTx: TransactionalDatabase<S> = createPgliteClient()
void q
void neonTx
void neonServerlessTx
void postgresJsTx
void pgliteTx

// (c) D1 capability truthfulness — public D1 has query + atomic batch, never callback transactions.
declare const d1Binding: unknown
const d1 = createD1Client(d1Binding)
type D1HasNoTransaction = 'transaction' extends keyof typeof d1 ? false : true
const d1HasNoTransaction: D1HasNoTransaction = true
const d1Items: readonly [D1BatchItem<{ id: string }>, D1BatchItem<{ count: number }>] = null as unknown as readonly [D1BatchItem<{ id: string }>, D1BatchItem<{ count: number }>]
type D1BatchRows = Awaited<ReturnType<typeof d1.batch<typeof d1Items>>>
const d1Rows: readonly [{ id: string }[], { count: number }[]] = null as unknown as D1BatchRows
void d1HasNoTransaction
void d1Rows
// Asserted as a conditional type rather than a compiler suppression directive: a suppression passes
// whenever its line errors for ANY reason, so it would keep passing if the assignment broke for an
// unrelated one. This form fails only for the property under test — D1 is not a transaction consumer.
type D1NotTransactional = typeof d1 extends TransactionalDatabase<S> ? false : true
const d1NotTransactional: D1NotTransactional = true
void d1NotTransactional
