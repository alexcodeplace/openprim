import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { PromotionsSchema } from './schema.js'

export class PromoMigrateError extends Error {
  override readonly name = 'PromoMigrateError'
  readonly code = 'PROMO_MIGRATE' as const

  constructor(readonly detail: string) {
    super(`promo migrate: ${detail}`)
  }
}

export function isPromoMigrateError(e: unknown): e is PromoMigrateError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'PromoMigrateError' &&
    (e as { code?: unknown }).code === 'PROMO_MIGRATE'
  )
}

const MIGRATION_STATEMENTS = [
  sql`
    CREATE TABLE IF NOT EXISTS promo (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code text NOT NULL,
      kind text NOT NULL,
      value_bps integer,
      value_amount bigint,
      currency text,
      sealed_at timestamptz(3),
      max_discount_amount bigint,
      bogo_buy_qty integer,
      bogo_get_qty integer,
      scope jsonb NOT NULL,
      eligibility jsonb NOT NULL,
      funder text NOT NULL,
      max_uses integer,
      per_user_cap integer,
      uses integer NOT NULL DEFAULT 0,
      starts_at timestamptz,
      ends_at timestamptz,
      min_order_amount bigint,
      max_order_amount bigint,
      active boolean NOT NULL DEFAULT true,
      vendor_id text,
      created_at timestamptz NOT NULL DEFAULT NOW(),
      updated_at timestamptz NOT NULL DEFAULT NOW(),
      CONSTRAINT promo_value_bps_chk CHECK (
        value_bps IS NULL OR (value_bps > 0 AND value_bps <= 10000)
      ),
      CONSTRAINT promo_value_amount_chk CHECK (value_amount IS NULL OR value_amount > 0),
      CONSTRAINT promo_max_discount_amount_chk CHECK (
        max_discount_amount IS NULL OR max_discount_amount > 0
      ),
      CONSTRAINT promo_max_order_amount_chk CHECK (
        max_order_amount IS NULL OR max_order_amount > 0
      ),
      CONSTRAINT promo_max_uses_chk CHECK (max_uses IS NULL OR max_uses > 0),
      CONSTRAINT promo_per_user_cap_chk CHECK (per_user_cap IS NULL OR per_user_cap > 0)
    )
  `,
  sql`
    ALTER TABLE promo
    ADD COLUMN IF NOT EXISTS max_discount_amount bigint
  `,
  sql`
    ALTER TABLE promo
    ADD COLUMN IF NOT EXISTS max_order_amount bigint
  `,
  sql`
    BEGIN
      ALTER TABLE promo
      ADD CONSTRAINT promo_max_discount_amount_chk
      CHECK (max_discount_amount IS NULL OR max_discount_amount > 0);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END
  `,
  sql`
    BEGIN
      ALTER TABLE promo
      ADD CONSTRAINT promo_max_order_amount_chk
      CHECK (max_order_amount IS NULL OR max_order_amount > 0);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END
  `,
  sql`
    CREATE TABLE IF NOT EXISTS promo_user_usage (
      promo_id uuid NOT NULL,
      user_id text NOT NULL,
      uses integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT NOW(),
      updated_at timestamptz NOT NULL DEFAULT NOW(),
      PRIMARY KEY (promo_id, user_id)
    )
  `,
  sql`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_promo_code_platform
    ON promo (code)
    WHERE vendor_id IS NULL
  `,
  sql`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_promo_code_vendor
    ON promo (code, vendor_id)
    WHERE vendor_id IS NOT NULL
  `,
]

export async function pushSchema<S extends PromotionsSchema>(db: Querier<S>): Promise<void> {
  try {
    for (const statement of MIGRATION_STATEMENTS) {
      await db.execute(createInTurn(statement))
    }
    await addIdentity(db)
    await addRedemptions(db)
  } catch (e) {
    throw new PromoMigrateError(e instanceof Error ? e.message : String(e))
  }
}

/** Older tables don't have these columns yet. */
async function addIdentity<S extends PromotionsSchema>(db: Querier<S>): Promise<void> {
  await db.execute(sql`ALTER TABLE promo ADD COLUMN IF NOT EXISTS operation_id text`)
  await db.execute(sql`ALTER TABLE promo ADD COLUMN IF NOT EXISTS creation_hash text`)
  await db.execute(sql`ALTER TABLE promo ADD COLUMN IF NOT EXISTS sealed_at timestamptz(3)`)
  await db.execute(sql`DO $$ BEGIN
    ALTER TABLE promo ADD CONSTRAINT promo_lifecycle_identity_check CHECK (
      (operation_id IS NULL AND creation_hash IS NULL) OR
      (operation_id IS NOT NULL AND creation_hash IS NOT NULL AND
       operation_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND creation_hash ~ '^[0-9a-f]{64}$')
    ); EXCEPTION WHEN duplicate_object THEN NULL; END $$`)
  await db.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS promo_operation_platform_uq
    ON promo(operation_id) WHERE vendor_id IS NULL AND operation_id IS NOT NULL`))
  await db.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS promo_operation_vendor_uq
    ON promo(vendor_id,operation_id) WHERE vendor_id IS NOT NULL AND operation_id IS NOT NULL`))
  await db.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS promo_management_page_idx ON promo(vendor_id,created_at,id)`))
}

async function addRedemptions<S extends PromotionsSchema>(db: Querier<S>): Promise<void> {
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS promo_recipient (
    promo_id uuid NOT NULL REFERENCES promo(id), user_id text NOT NULL,
    PRIMARY KEY(promo_id,user_id),
    CONSTRAINT promo_recipient_user_check CHECK(length(user_id) BETWEEN 1 AND 200)
  )`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS promo_reservation (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), promo_id uuid NOT NULL REFERENCES promo(id),
    checkout_id text NOT NULL, user_id text, vendor_id text, code_snapshot text NOT NULL,
    request_hash text NOT NULL, hold_seconds integer NOT NULL, currency text NOT NULL,
    funder text NOT NULL, amount bigint NOT NULL, charged_user boolean NOT NULL,
    state text NOT NULL DEFAULT 'reserved', created_at timestamptz(3) NOT NULL DEFAULT now(),
    expires_at timestamptz(3) NOT NULL,
    CONSTRAINT promo_reservation_amount_check CHECK (amount > 0 AND currency ~ '^[A-Z]{3}$'),
    CONSTRAINT promo_reservation_state_check CHECK (state IN ('reserved','committed','consumed','released')),
    CONSTRAINT promo_reservation_hold_check CHECK (hold_seconds BETWEEN 1 AND 86400 AND expires_at > created_at),
    CONSTRAINT promo_reservation_user_check CHECK (NOT charged_user OR user_id IS NOT NULL)
  )`))
  // Promotions that an app saved itself can have any code, and can be paid by the platform for one vendor.
  await db.execute(sql`ALTER TABLE promo_reservation
    DROP CONSTRAINT IF EXISTS promo_reservation_identity_check, DROP CONSTRAINT IF EXISTS promo_reservation_funder_check`)
  await db.execute(sql`DO $$ BEGIN
    ALTER TABLE promo_reservation ADD CONSTRAINT promo_reservation_checkout_check CHECK (
      checkout_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' AND request_hash ~ '^[0-9a-f]{64}$'
    ); EXCEPTION WHEN duplicate_object THEN NULL; END $$`)
  await db.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS promo_reservation_checkout_uq ON promo_reservation(checkout_id)`))
  await db.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS promo_reservation_promo_idx ON promo_reservation(promo_id)`))
  await db.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS promo_reservation_expiry_idx ON promo_reservation(expires_at,id) WHERE state = 'reserved'`))
  await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS promo_reservation_line (
    reservation_id uuid NOT NULL REFERENCES promo_reservation(id), line_id text NOT NULL,
    position integer NOT NULL, amount bigint NOT NULL,
    PRIMARY KEY(reservation_id,line_id),
    CONSTRAINT promo_reservation_line_value_check CHECK (
      amount >= 0 AND position BETWEEN 0 AND 255 AND length(line_id) BETWEEN 1 AND 128)
  )`))
  await db.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS promo_reservation_line_position_uq ON promo_reservation_line(reservation_id,position)`))
}
