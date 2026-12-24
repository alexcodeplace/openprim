import { sql } from 'drizzle-orm'
import { bigint, check, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { programClick } from '../programs/schema.js'
import { referralLinksTable, referralsTable } from '@openprim/affiliate/schema'
import type { WelcomeBindingState, WelcomeIncentiveState, WelcomeReason, WelcomePolicySettings } from './types.js'

/** Affiliate-owned binding evidence only; optional promotion runtime stays in the composition entrypoint. */
export const welcomeGrant = pgTable('affiliate_welcome_grant', {
  id: uuid('id').primaryKey().defaultRandom(), userId: uuid('user_id').notNull(), programKey: text('program_key').notNull(),
  requestHash: text('request_hash').notNull(), sourceHash: text('source_hash').notNull(),
  signupEventId: text('signup_event_id').notNull(), signupAt: timestamp('signup_at', { withTimezone: true, precision: 3 }).notNull(),
  anchorReceiptId: uuid('anchor_receipt_id'), visitorHash: text('visitor_hash'),
  receiptId: uuid('receipt_id').references(() => programClick.id), linkId: uuid('link_id').references(() => referralLinksTable.id),
  beneficiaryUserId: uuid('beneficiary_user_id'), referralId: uuid('referral_id').references(() => referralsTable.id),
  clickedAt: timestamp('clicked_at', { withTimezone: true, precision: 3 }), receiptExpiresAt: timestamp('receipt_expires_at', { withTimezone: true, precision: 3 }),
  ipHash: text('ip_hash'), amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(), currency: text('currency').notNull(),
  policy: jsonb('policy').$type<WelcomePolicySettings>().notNull(),
  bindingState: text('binding_state').$type<WelcomeBindingState>().notNull(), incentiveState: text('incentive_state').$type<WelcomeIncentiveState>().notNull(),
  reason: text('reason').$type<WelcomeReason>(),
  promotionId: uuid('promotion_id'), promotionCode: text('promotion_code'), promotionSealedAt: timestamp('promotion_sealed_at', { withTimezone: true, precision: 3 }),
  expiresAt: timestamp('expires_at', { withTimezone: true, precision: 3 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(), updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [
  uniqueIndex('affiliate_welcome_grant_user_uq').on(t.userId),
  index('affiliate_welcome_grant_referral_idx').on(t.referralId),
  check('welcome_grant_identity_check', sql`${t.programKey} ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$' AND ${t.signupEventId} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' AND ${t.requestHash} ~ '^[a-f0-9]{64}$' AND ${t.sourceHash} ~ '^[a-f0-9]{64}$'`),
  check('welcome_grant_anchor_check', sql`(${t.anchorReceiptId} IS NULL OR ${t.visitorHash} IS NOT NULL) AND (${t.visitorHash} IS NULL OR ${t.visitorHash} ~ '^[a-f0-9]{64}$')`),
  check('welcome_grant_attribution_check', sql`(${t.receiptId} IS NULL AND ${t.linkId} IS NULL AND ${t.beneficiaryUserId} IS NULL AND ${t.clickedAt} IS NULL AND ${t.receiptExpiresAt} IS NULL AND ${t.ipHash} IS NULL AND ${t.referralId} IS NULL) OR (${t.receiptId} IS NOT NULL AND ${t.linkId} IS NOT NULL AND ${t.beneficiaryUserId} IS NOT NULL AND ${t.clickedAt} IS NOT NULL AND ${t.receiptExpiresAt} IS NOT NULL AND ${t.ipHash} IS NOT NULL AND ${t.ipHash} ~ '^[a-f0-9]{16}$' AND ${t.receiptExpiresAt} > ${t.clickedAt} AND ${t.clickedAt} <= ${t.signupAt})`),
  check('welcome_grant_state_check', sql`(${t.bindingState} = 'accepted' AND ${t.incentiveState} IN ('issued','expired') AND ${t.referralId} IS NOT NULL) OR (${t.bindingState} = 'held' AND ${t.incentiveState} = 'pending' AND ${t.referralId} IS NOT NULL) OR (${t.bindingState} IN ('excluded','rejected') AND ${t.incentiveState} = 'none')`),
  check('welcome_grant_promotion_check', sql`(${t.incentiveState} = 'issued' AND ${t.promotionId} IS NOT NULL AND ${t.promotionCode} IS NOT NULL AND ${t.promotionCode} ~ '^WELCOME_[A-F0-9]{36}$' AND ${t.promotionSealedAt} IS NOT NULL) OR (${t.incentiveState} <> 'issued' AND ${t.promotionId} IS NULL AND ${t.promotionCode} IS NULL AND ${t.promotionSealedAt} IS NULL)`),
  check('welcome_grant_money_check', sql`${t.amountMinor} > 0 AND ${t.currency} ~ '^[A-Z]{3}$' AND ${t.expiresAt} > ${t.signupAt}`),
  check('welcome_grant_policy_check', sql`jsonb_typeof(${t.policy}) = 'object' AND NOT (${t.policy} ? 'amountMinor') AND ${t.policy}->>'programKey' IS NOT NULL AND ${t.policy}->>'currency' IS NOT NULL AND ${t.policy}->>'programKey' = ${t.programKey} AND ${t.policy}->>'currency' = ${t.currency}`),
  check('welcome_grant_reason_check', sql`${t.reason} IS NULL OR ${t.reason} IN ('NO_ATTRIBUTION','SIGNUP_WINDOW_EXPIRED','LATE_ATTRIBUTION','SELF_REFERRAL','REFERRAL_CONFLICT','FRAUD_HOLD','FRAUD_BLOCK','INCENTIVE_EXPIRED','REVIEW_REJECTED')`),
])
export const welcomeReview = pgTable('affiliate_welcome_review', {
  id: uuid('id').primaryKey().defaultRandom(), grantId: uuid('grant_id').notNull().references(() => welcomeGrant.id),
  operationId: text('operation_id').notNull(), actorUserId: uuid('actor_user_id').notNull(),
  action: text('action').$type<'retry' | 'reject'>().notNull(), reason: text('reason').notNull(),
  resultBindingState: text('result_binding_state').$type<WelcomeBindingState>().notNull(),
  resultIncentiveState: text('result_incentive_state').$type<WelcomeIncentiveState>().notNull(),
  resultReason: text('result_reason').$type<WelcomeReason>(), resultReferralId: uuid('result_referral_id'),
  resultPromotionId: uuid('result_promotion_id'), resultPromotionCode: text('result_promotion_code'),
  resultPromotionSealedAt: timestamp('result_promotion_sealed_at', { withTimezone: true, precision: 3 }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true, precision: 3 }).notNull(),
}, t => [
  uniqueIndex('affiliate_welcome_review_operation_uq').on(t.grantId, t.operationId),
  check('welcome_review_identity_check', sql`${t.operationId} ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' AND ${t.action} IN ('retry','reject') AND length(${t.reason}) BETWEEN 1 AND 500 AND btrim(${t.reason}) = ${t.reason} AND ${t.reason} !~ '[[:cntrl:]]'`),
  check('welcome_review_state_check', sql`(${t.resultBindingState} = 'accepted' AND ${t.resultIncentiveState} IN ('issued','expired') AND ${t.resultReferralId} IS NOT NULL) OR (${t.resultBindingState} = 'held' AND ${t.resultIncentiveState} = 'pending' AND ${t.resultReferralId} IS NOT NULL) OR (${t.resultBindingState} = 'rejected' AND ${t.resultIncentiveState} = 'none' AND ${t.resultReferralId} IS NOT NULL)`),
  check('welcome_review_promotion_check', sql`(${t.resultIncentiveState} = 'issued' AND ${t.resultPromotionId} IS NOT NULL AND ${t.resultPromotionCode} IS NOT NULL AND ${t.resultPromotionCode} ~ '^WELCOME_[A-F0-9]{36}$' AND ${t.resultPromotionSealedAt} IS NOT NULL) OR (${t.resultIncentiveState} <> 'issued' AND ${t.resultPromotionId} IS NULL AND ${t.resultPromotionCode} IS NULL AND ${t.resultPromotionSealedAt} IS NULL)`),
])
