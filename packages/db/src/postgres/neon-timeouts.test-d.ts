import type { HTTPTransactionOptions } from '@neondatabase/serverless'
import type { TransactionalDatabase } from '../index.js'
import { neon, type NeonOptions } from './neon.js'
import { createNeonServerlessClient, type NeonServerlessTimeoutOptions } from './neon-serverless.js'

const signal = new AbortController().signal
const native: HTTPTransactionOptions<false, false>['fetchOptions'] = { signal }
const options: NeonOptions = { fetchOptions: native }
const joined: TransactionalDatabase<Record<string, unknown>> = neon('', undefined, options)
const timeouts: NeonServerlessTimeoutOptions = {
  connectionTimeoutMillis: 100, query_timeout: 200, statement_timeout: 150,
}
const serverless = createNeonServerlessClient({ connectionString: '', poolConfig: timeouts })
const portable: TransactionalDatabase<Record<string, unknown>> = serverless
const closed: Promise<void> = serverless.close()
void joined
void portable
void closed
type FactoryInput = Parameters<typeof createNeonServerlessClient>[0]
type AcceptsExternalPool = 'pool' extends keyof FactoryInput ? true : false
type AcceptsDisabledTimeout = false extends NonNullable<NeonServerlessTimeoutOptions['statement_timeout']> ? true : false
type AcceptsNativeOptions = 'options' extends keyof NeonServerlessTimeoutOptions ? true : false
const acceptsExternalPool: AcceptsExternalPool = false
const acceptsDisabledTimeout: AcceptsDisabledTimeout = false
const acceptsNativeOptions: AcceptsNativeOptions = false
void acceptsExternalPool
void acceptsDisabledTimeout
void acceptsNativeOptions

const terminated: Promise<void> = serverless.terminate()
const defaultServerless = createNeonServerlessClient({ connectionString: '' })
type HasDefaultTerminate = 'terminate' extends keyof typeof defaultServerless ? true : false
const hasDefaultTerminate: HasDefaultTerminate = false
void terminated
void hasDefaultTerminate

const operationOwned = createNeonServerlessClient({
  connectionString: '',
  operation: { signal, remainingMs: () => 100 },
})
const operationTerminated: Promise<void> = operationOwned.terminate()
void operationTerminated
