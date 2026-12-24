import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import type { AffiliateSchema } from '@openprim/affiliate/schema'
import { safely } from './errors.js'

/** Upgrade only this capability's tables/metadata; the caller migrates the existing affiliate base first. */
export async function pushProgramsSchema<S extends AffiliateSchema>(q: Querier<S>): Promise<void> {
  await safely(async () => {
    await q.execute(sql`ALTER TABLE referral_links
      ADD COLUMN IF NOT EXISTS program_key text,
      ADD COLUMN IF NOT EXISTS operation_id text,
      ADD COLUMN IF NOT EXISTS target_path text,
      ADD COLUMN IF NOT EXISTS disabled_by_admin_at timestamptz`)
    await q.execute(createInTurn(sql`
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'referral_links'::regclass AND conname = 'referral_links_program_metadata_check') THEN
        ALTER TABLE referral_links ADD CONSTRAINT referral_links_program_metadata_check CHECK (
          (program_key IS NULL AND operation_id IS NULL AND target_path IS NULL)
          OR (program_key IS NOT NULL AND operation_id IS NOT NULL AND target_path IS NOT NULL
            AND program_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'
            AND operation_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'
            AND length(target_path) BETWEEN 1 AND 2048
            AND left(target_path, 1) = '/' AND left(target_path, 2) <> '//'
            AND target_path !~ '[[:cntrl:]]' AND position(chr(92) in target_path) = 0
            AND code ~ '^[A-F0-9]{32}$'));
      END IF`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS referral_links_program_operation_uq ON referral_links(owner_user_id, operation_id)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS referral_links_program_owner_idx ON referral_links(owner_user_id, program_key, created_at, id)`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS affiliate_program_terms (
      enrollment_id uuid NOT NULL REFERENCES affiliate_enrollments(id),
      terms_version text NOT NULL, accepted_at timestamptz(3) NOT NULL,
      PRIMARY KEY(enrollment_id, terms_version),
      CONSTRAINT affiliate_program_terms_version_check CHECK (length(terms_version) BETWEEN 1 AND 128 AND btrim(terms_version) = terms_version AND terms_version !~ '[[:cntrl:]]')
    )`))
    await q.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS affiliate_program_click (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), link_id uuid NOT NULL REFERENCES referral_links(id),
      visitor_hash text NOT NULL, operation_id text NOT NULL, request_hash text NOT NULL, ip_hash text NOT NULL,
      created_at timestamptz(3) NOT NULL, expires_at timestamptz(3) NOT NULL, codes text[] NOT NULL,
      CONSTRAINT affiliate_program_click_identity_check CHECK (visitor_hash ~ '^[a-f0-9]{64}$' AND request_hash ~ '^[a-f0-9]{64}$' AND ip_hash ~ '^[a-f0-9]{16}$' AND operation_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'),
      CONSTRAINT affiliate_program_click_expiry_check CHECK (expires_at > created_at),
      CONSTRAINT affiliate_program_click_codes_check CHECK (cardinality(codes) <= 64 AND array_position(codes, NULL) IS NULL AND length(array_to_string(codes, '')) <= 6400 AND array_to_string(codes, '') !~ '[^A-Z0-9_:-]')
    )`))
    await q.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS affiliate_program_click_operation_uq ON affiliate_program_click(visitor_hash, operation_id)`))
    await q.execute(createInTurn(sql`CREATE INDEX IF NOT EXISTS affiliate_program_click_visitor_time_idx ON affiliate_program_click(visitor_hash, created_at, id)`))
  })
}
