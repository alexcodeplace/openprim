import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { CheckoutSchema } from './schema.js'

export class CheckoutMigrateError extends Error {
  override readonly name = 'CheckoutMigrateError'
  readonly code = 'CHECKOUT_MIGRATE' as const

  constructor(readonly detail: string) {
    super(`checkout migrate: ${detail}`)
  }
}

export function isCheckoutMigrateError(e: unknown): e is CheckoutMigrateError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'CheckoutMigrateError' &&
    (e as { code?: unknown }).code === 'CHECKOUT_MIGRATE'
  )
}

const MIGRATION_STATEMENTS = [
  sql`
    CREATE TABLE IF NOT EXISTS checkout_request (
      idempotency_key text PRIMARY KEY,
      buyer_user_id uuid NOT NULL,
      request_hash text NOT NULL CONSTRAINT checkout_request_hash_chk CHECK (request_hash ~ '^[0-9a-f]{64}$'),
      order_id uuid,
      promo_code text,
      created_at timestamptz NOT NULL DEFAULT NOW()
    )
  `,
  sql`ALTER TABLE checkout_request ADD COLUMN IF NOT EXISTS promo_code text`,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS checkout_request_order_uq ON checkout_request (order_id)`,
  sql`
    CREATE TABLE IF NOT EXISTS checkout_session (
      order_id uuid PRIMARY KEY,
      client_secret text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT NOW(),
      updated_at timestamptz NOT NULL DEFAULT NOW()
    )
  `,
  sql`
    CREATE TABLE IF NOT EXISTS checkout_cart (
      buyer_user_id uuid NOT NULL,
      cart_id text NOT NULL,
      order_id uuid NOT NULL,
      provider_ref text,
      created_at timestamptz NOT NULL DEFAULT NOW(),
      CONSTRAINT checkout_cart_pk PRIMARY KEY (buyer_user_id, cart_id)
    )
  `,
  sql`CREATE UNIQUE INDEX IF NOT EXISTS checkout_cart_order_uq ON checkout_cart (order_id)`,
]

export async function pushSchema(db: Querier<CheckoutSchema>): Promise<void> {
  try {
    for (const statement of MIGRATION_STATEMENTS) {
      await db.execute(createInTurn(statement))
    }
  } catch (e) {
    throw new CheckoutMigrateError(e instanceof Error ? e.message : String(e))
  }
}
