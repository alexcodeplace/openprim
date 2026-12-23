import type { Database } from '@openprim/db'
import type { BillingSchema } from './schema.js'

/**
 * Your database, not a transaction. What these stores save has to stay when the work after it fails, and a transaction would
 * undo it.
 */
export type StoreDatabase<S extends BillingSchema = BillingSchema> = Database<S> & { readonly $platformTransaction?: never }
