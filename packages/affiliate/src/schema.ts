import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

export const referralKindEnum = pgEnum('referral_kind', ['referral', 'affiliate'])

export const referralStatusEnum = pgEnum('referral_status', [
  'pending',
  'qualified',
  'rejected',
  'quarantined',
])

export const referralLinksTable = pgTable(
  'referral_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: uuid('owner_user_id').notNull(),
    code: text('code').notNull().unique(),
    kind: referralKindEnum('kind').notNull().default('referral'),
    commissionPctOverride: integer('commission_pct_override'),
    commissionWindowDaysOverride: integer('commission_window_days_override'),
    programKey: text('program_key'),
    operationId: text('operation_id'),
    targetPath: text('target_path'),
    active: boolean('active').notNull().default(true),
    /** When an administrator switched the link off. Its owner can't switch it on again until an administrator does. */
    disabledByAdminAt: timestamp('disabled_by_admin_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('referral_links_owner_idx').on(t.ownerUserId),
    uniqueIndex('referral_links_program_operation_uq').on(t.ownerUserId, t.operationId),
    index('referral_links_program_owner_idx').on(t.ownerUserId, t.programKey, t.createdAt, t.id),
    check('referral_links_program_metadata_check', sql`
      (${t.programKey} IS NULL AND ${t.operationId} IS NULL AND ${t.targetPath} IS NULL)
      OR (${t.programKey} IS NOT NULL AND ${t.operationId} IS NOT NULL AND ${t.targetPath} IS NOT NULL
        AND ${t.programKey} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'
        AND ${t.operationId} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'
        AND length(${t.targetPath}) BETWEEN 1 AND 2048
        AND left(${t.targetPath}, 1) = '/' AND left(${t.targetPath}, 2) <> '//'
        AND ${t.targetPath} !~ '[[:cntrl:]]' AND position(chr(92) in ${t.targetPath}) = 0
        AND ${t.code} ~ '^[A-F0-9]{32}$')
    `),
  ],
)

export const referralsTable = pgTable(
  'referrals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    referrerUserId: uuid('referrer_user_id').notNull(),
    refereeUserId: uuid('referee_user_id').notNull().unique(),
    linkId: uuid('link_id')
      .notNull()
      .references(() => referralLinksTable.id),
    kind: referralKindEnum('kind').notNull(),
    status: referralStatusEnum('status').notNull().default('pending'),
    qualifiedAt: timestamp('qualified_at', { withTimezone: true }),
    clickedAt: timestamp('clicked_at', { withTimezone: true }),
    commissionPct: integer('commission_pct'),
    commissionWindowEndsAt: timestamp('commission_window_ends_at', { withTimezone: true }),
    commissionOrdersRemaining: integer('commission_orders_remaining'),
    refereePromoCodeId: uuid('referee_promo_code_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    visitorIdReferrer: text('visitor_id_referrer'),
    visitorIdReferee: text('visitor_id_referee'),
    ipHashReferee: text('ip_hash_referee'),
    quarantinedAt: timestamp('quarantined_at', { withTimezone: true }),
  },
  (t) => [
    index('referrals_referrer_idx').on(t.referrerUserId),
    index('referrals_referrer_status_idx').on(t.referrerUserId, t.status),
  ],
)

export const affiliateEntryTypeEnum = pgEnum('affiliate_entry_type', [
  'affiliate_commission',
  'referral_reward',
  'refund_clawback',
  'adjustment',
  'redemption', // affiliate WITHDRAWAL/payout entry type — payout debit writes it, settlement verifies it (§3.3); NOT a commerce clone
])

export const affiliateEntriesTable = pgTable(
  'affiliate_entries',
  {
    entryId: uuid('entry_id').primaryKey(), // → ledgerEntries.id (cross-package; NO .references())
    ownerId: text('owner_id').notNull(),
    entryType: affiliateEntryTypeEnum('entry_type').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id').notNull(),
    referralId: uuid('referral_id').references(() => referralsTable.id), // intra-package FK — OK
    resolvedPct: smallint('resolved_pct'),
    memo: text('memo'),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('affiliate_entries_idem_uq').on(t.entryType, t.sourceType, t.sourceId),
    index('affiliate_entries_source_idx').on(t.sourceType, t.sourceId),
    index('affiliate_entries_unconsumed_idx').on(t.sourceType, t.sourceId).where(sql`${t.consumedAt} IS NULL`),
  ],
)
export type AffiliateEntry = typeof affiliateEntriesTable.$inferSelect
export type NewAffiliateEntry = typeof affiliateEntriesTable.$inferInsert

export const affiliateEnrollmentStatusEnum = pgEnum('affiliate_enrollment_status', [
  'active',
  'suspended',
  'revoked',
])

export const affiliateStripeStatusEnum = pgEnum('affiliate_stripe_status', [
  'none',
  'pending',
  'restricted',
  'enabled',
  'rejected',
])

export const affiliateEnrollmentsTable = pgTable(
  'affiliate_enrollments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().unique(),
    status: affiliateEnrollmentStatusEnum('status').notNull(),
    commissionPct: integer('commission_pct'),
    enrolledAt: timestamp('enrolled_at', { withTimezone: true }).notNull().defaultNow(),
    suspendedAt: timestamp('suspended_at', { withTimezone: true }),
    suspendedReason: text('suspended_reason'),
    stripeAccountId: text('stripe_account_id').unique(),
    stripeStatus: affiliateStripeStatusEnum('stripe_status').notNull().default('none'),
    stripePayoutsEnabled: boolean('stripe_payouts_enabled').notNull().default(false),
    stripeUpdatedAt: timestamp('stripe_updated_at', { withTimezone: true }),
    tosAcceptedAt: timestamp('tos_accepted_at', { withTimezone: true }).notNull(),
    tosVersion: text('tos_version').notNull(),
  },
  (t) => [
    index('affiliate_enrollments_status_idx').on(t.status),
    index('affiliate_enrollments_stripe_acct_idx')
      .on(t.stripeAccountId)
      .where(sql`${t.stripeAccountId} IS NOT NULL`),
  ],
)

export const affiliatePayoutStatusEnum = pgEnum('affiliate_payout_status', [
  'requested',
  'approved',
  'processing',
  'paid',
  'failed',
  'cancelled',
])

export const affiliatePayoutsTable = pgTable(
  'affiliate_payouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id'),
    enrollmentId: uuid('enrollment_id').references(() => affiliateEnrollmentsTable.id),
    fundingAccountId: uuid('funding_account_id'),
    fundingOwnerRef: text('funding_owner_ref'),
    amountAgorot: bigint('amount_agorot', { mode: 'bigint' }).notNull(),
    status: affiliatePayoutStatusEnum('status').notNull(),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedByUserId: uuid('approved_by_user_id'),
    processingAt: timestamp('processing_at', { withTimezone: true }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    failureReason: text('failure_reason'),
    stripeTransferId: text('stripe_transfer_id').unique(),
    stripePayoutId: text('stripe_payout_id').unique(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    ledgerEntryId: uuid('ledger_entry_id').unique(),
  },
  (t) => [
    index('affiliate_payouts_user_idx').on(t.userId, t.requestedAt),
    index('affiliate_payouts_status_idx').on(t.status),
    uniqueIndex('affiliate_payouts_one_active_idx')
      .on(t.userId)
      .where(sql`${t.status} IN ('requested', 'approved', 'processing')`),
    uniqueIndex('affiliate_payouts_one_active_account_idx')
      .on(t.fundingAccountId)
      .where(sql`${t.status} IN ('requested', 'approved', 'processing')`),
    check('affiliate_payouts_funding_check', sql`
      (${t.userId} IS NOT NULL AND ${t.enrollmentId} IS NOT NULL AND ${t.fundingAccountId} IS NULL AND ${t.fundingOwnerRef} IS NULL)
      OR (${t.userId} IS NULL AND ${t.enrollmentId} IS NULL AND ${t.fundingAccountId} IS NOT NULL AND ${t.fundingOwnerRef} IS NOT NULL)
    `),
  ],
)

export type ReviewedPayoutState = 'ready' | 'submitting' | 'submitted' | 'pending' | 'unknown' | 'paid' | 'failed' | 'cancelled'

/** Provider-neutral immutable request snapshot; legacy Stripe columns are not repurposed. */
export const affiliatePayoutTransfersTable = pgTable('affiliate_payout_transfers', {
  payoutId: uuid('payout_id').primaryKey().references(() => affiliatePayoutsTable.id),
  provider: text('provider').notNull(),
  currency: text('currency').notNull(),
  recipientKind: text('recipient_kind').$type<'email' | 'account'>().notNull(),
  recipientId: text('recipient_id').notNull(),
  state: text('state').$type<ReviewedPayoutState>().notNull().default('ready'),
  providerRef: text('provider_ref'),
  approvalMode: text('approval_mode').$type<'manual' | 'automatic'>(),
  approvedBy: text('approved_by'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  attemptedAt: timestamp('attempted_at', { withTimezone: true }),
  checkedAt: timestamp('checked_at', { withTimezone: true }),
  errorCode: text('error_code'),
}, table => [
  uniqueIndex('affiliate_payout_transfers_provider_ref_uq').on(table.provider, table.providerRef),
  index('affiliate_payout_transfers_state_idx').on(table.state),
  check('affiliate_payout_transfers_state_check', sql`${table.state} IN ('ready','submitting','submitted','pending','unknown','paid','failed','cancelled')`),
  check('affiliate_payout_transfers_recipient_check', sql`${table.recipientKind} IN ('email','account')`),
  check('affiliate_payout_transfers_approval_check', sql`${table.approvalMode} IS NULL OR ${table.approvalMode} = 'automatic' OR (${table.approvalMode} = 'manual' AND ${table.approvedBy} IS NOT NULL)`),
])

/** Immutable audit log of every fraud-engine decision point. */
export const fraudEventsTable = pgTable(
  'fraud_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    referralId: uuid('referral_id').references(() => referralsTable.id),
    decisionPoint: text('decision_point').notNull(),
    adapter: text('adapter').notNull(),
    action: text('action').notNull(),
    codes: text('codes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    detail: jsonb('detail'),
    resolvedBy: uuid('resolved_by'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('fraud_events_user_ts_idx').on(t.userId, t.ts.desc()),
    index('fraud_events_resolved_ts_idx').on(t.resolvedAt, t.ts.desc()),
    index('fraud_events_referral_idx')
      .on(t.referralId)
      .where(sql`${t.referralId} IS NOT NULL`),
    uniqueIndex('fraud_events_open_uq')
      .on(t.userId, t.referralId, t.decisionPoint, t.adapter)
      .where(sql`${t.referralId} IS NOT NULL AND ${t.resolvedAt} IS NULL`),
    uniqueIndex('fraud_events_open_noref_uq')
      .on(t.userId, t.decisionPoint, t.adapter)
      .where(sql`${t.referralId} IS NULL AND ${t.resolvedAt} IS NULL`),
  ],
)

export const affiliateSchema = {
  referralLinksTable,
  referralsTable,
  affiliateEntriesTable,
  affiliateEnrollmentsTable,
  affiliatePayoutsTable,
  affiliatePayoutTransfersTable,
  fraudEventsTable,
}

export type AffiliateSchema = typeof affiliateSchema

export type ReferralLink = typeof referralLinksTable.$inferSelect
export type NewReferralLink = typeof referralLinksTable.$inferInsert
export type Referral = typeof referralsTable.$inferSelect
export type NewReferral = typeof referralsTable.$inferInsert
export type AffiliateEnrollment = typeof affiliateEnrollmentsTable.$inferSelect
export type NewAffiliateEnrollment = typeof affiliateEnrollmentsTable.$inferInsert
export type AffiliatePayout = typeof affiliatePayoutsTable.$inferSelect
export type NewAffiliatePayout = typeof affiliatePayoutsTable.$inferInsert
export type FraudEvent = typeof fraudEventsTable.$inferSelect
export type NewFraudEvent = typeof fraudEventsTable.$inferInsert
