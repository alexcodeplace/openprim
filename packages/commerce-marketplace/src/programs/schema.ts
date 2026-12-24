import { sql } from 'drizzle-orm'
import { check, index, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { affiliateEnrollmentsTable, affiliateSchema, referralLinksTable, type AffiliateSchema } from '@openprim/affiliate/schema'

export const programTerms = pgTable('affiliate_program_terms', {
  enrollmentId: uuid('enrollment_id').notNull().references(() => affiliateEnrollmentsTable.id),
  termsVersion: text('terms_version').notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true, precision: 3 }).notNull(),
}, table => [
  primaryKey({ columns: [table.enrollmentId, table.termsVersion] }),
  check('affiliate_program_terms_version_check', sql`length(${table.termsVersion}) BETWEEN 1 AND 128 AND btrim(${table.termsVersion}) = ${table.termsVersion} AND ${table.termsVersion} !~ '[[:cntrl:]]'`),
])
export const programClick = pgTable('affiliate_program_click', {
  id: uuid('id').primaryKey().defaultRandom(),
  linkId: uuid('link_id').notNull().references(() => referralLinksTable.id),
  visitorHash: text('visitor_hash').notNull(),
  operationId: text('operation_id').notNull(),
  requestHash: text('request_hash').notNull(),
  ipHash: text('ip_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true, precision: 3 }).notNull(),
  codes: text('codes').array().notNull(),
}, table => [
  uniqueIndex('affiliate_program_click_operation_uq').on(table.visitorHash, table.operationId),
  index('affiliate_program_click_visitor_time_idx').on(table.visitorHash, table.createdAt, table.id),
  check('affiliate_program_click_identity_check', sql`${table.visitorHash} ~ '^[a-f0-9]{64}$' AND ${table.requestHash} ~ '^[a-f0-9]{64}$' AND ${table.ipHash} ~ '^[a-f0-9]{16}$' AND ${table.operationId} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'`),
  check('affiliate_program_click_expiry_check', sql`${table.expiresAt} > ${table.createdAt}`),
  check('affiliate_program_click_codes_check', sql`cardinality(${table.codes}) <= 64 AND array_position(${table.codes}, NULL) IS NULL AND length(array_to_string(${table.codes}, '')) <= 6400 AND array_to_string(${table.codes}, '') !~ '[^A-Z0-9_:-]'`),
])
export const programsSchema = { programTerms, programClick }
export type ProgramsDbSchema = AffiliateSchema & typeof programsSchema
export const programsDbSchema: ProgramsDbSchema = { ...affiliateSchema, ...programsSchema }
