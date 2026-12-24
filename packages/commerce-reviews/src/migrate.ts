import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { ReviewsMigrateError } from './errors.js'
import type { ReviewsSchema } from './schema.js'

const INCOMPATIBLE_TABLE = 'incompatible-existing-table'

function isIncompatibleTableError(e: unknown): boolean {
  for (let cur = e, depth = 0; typeof cur === 'object' && cur !== null && depth < 5; depth++) {
    if ((cur as { message?: unknown }).message === INCOMPATIBLE_TABLE) return true
    cur = (cur as { cause?: unknown }).cause
  }
  return false
}

/**
 * Creates the `review` table and its indexes if missing. An existing `review` table
 * in the current schema that lacks `purchase_id` (for example the host's own, unrelated table)
 * makes it throw `ReviewsMigrateError` with detail `'incompatible-existing-table'` and leaves
 * the table and its data untouched.
 */
export async function pushReviewsSchema(db: Querier<ReviewsSchema>): Promise<void> {
  try {
    // Preflight: refuse to adopt an existing review table of another shape.
    await db.execute(sql`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema() AND table_name = 'review'
        ) AND NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'review' AND column_name = 'purchase_id'
        ) THEN
          RAISE EXCEPTION 'incompatible-existing-table';
        END IF;
      END$$
    `)

    // CREATE TABLE (includes purchase_id NOT NULL)
    await db.execute(createInTurn(sql`
      CREATE TABLE IF NOT EXISTS review (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        product_id text NOT NULL,
        user_id text NOT NULL,
        purchase_id text NOT NULL,
        vendor_id text,
        rating integer NOT NULL CHECK (rating >= 1 AND rating <= 5),
        body text CHECK (body IS NULL OR length(body) <= 5000),
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        vendor_reply text CHECK (vendor_reply IS NULL OR length(vendor_reply) <= 5000),
        created_at timestamptz(3) NOT NULL DEFAULT NOW(),
        updated_at timestamptz(3) NOT NULL DEFAULT NOW()
      )
    `))

    // New unique index on (user_id, product_id, purchase_id)
    await db.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS review_user_product_purchase_uq ON review (user_id, product_id, purchase_id)`))

    // Product-status index (unchanged)
    await db.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS review_product_status_idx ON review (product_id, status)`))

    // Replace only the current review table's old index, after its replacement exists.
    await db.execute(sql`
      DO $$
      DECLARE review_oid oid := to_regclass(format('%I.review', current_schema()));
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
          WHERE i.indrelid = review_oid AND c.relname = 'review_user_product_uq'
        ) AND EXISTS (
          SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
          WHERE i.indrelid = review_oid AND c.relname = 'review_user_product_purchase_uq'
            AND i.indisunique AND i.indisvalid
        ) THEN
          EXECUTE format('DROP INDEX IF EXISTS %I.review_user_product_uq', current_schema());
        END IF;
      END$$
    `)
  } catch (e) {
    if (isIncompatibleTableError(e)) throw new ReviewsMigrateError(INCOMPATIBLE_TABLE)
    throw new ReviewsMigrateError(e instanceof Error ? e.message : String(e))
  }
}
