/**
 * Referral attribution helpers.
 *
 * resolveRefCode   — look up an active referral_links row by code.
 * isSelfReferral   — the same account, or two accounts with the same phone number.
 * bindReferralOnSignup — last-click bind of a new referee to the link owner.
 */

import { eq, and } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { referralLinksTable, referralsTable, type Referral, type ReferralLink } from './schema.js'
import { fraudParties, type FraudHostStore, type FraudParties } from './fraud/host-store.js'
import type { AdapterConfig } from './fraud/types.js'
import { FraudContextError } from './fraud/errors.js'
import { evaluateReferralSignup } from './signup-screening.js'

/** Adopter DB handle — generic over the host's combined schema. */
type AttributionDb = Querier<Record<string, unknown>>

// ---------------------------------------------------------------------------
// resolveRefCode
// ---------------------------------------------------------------------------

/**
 * Return the active referral_links row for the given code, or null if not
 * found / inactive.
 */
export async function resolveRefCode(
  db: AttributionDb,
  code: string,
): Promise<ReferralLink | null> {
  const [link] = await db
    .select()
    .from(referralLinksTable)
    .where(and(eq(referralLinksTable.code, code), eq(referralLinksTable.active, true)))
  return link ?? null
}

// ---------------------------------------------------------------------------
// isSelfReferral
// ---------------------------------------------------------------------------

/** Whether somebody refers themselves: with the same account, or with a second one that has the same phone number. `fraudParties` gives both. */
export function isSelfReferral({ referrer, referee }: FraudParties): boolean {
  return referrer.id === referee.id || (!!referrer.phoneIndex && referrer.phoneIndex === referee.phoneIndex)
}

// ---------------------------------------------------------------------------
// bindReferralOnSignup
// ---------------------------------------------------------------------------

/**
 * Bind a newly-registered referee to the link owner as a pending referral.
 *
 * Semantics:
 *  - Last-click (cookie overwritten on each touch; most recent click before
 *    signup binds) / one-per-account: referrals.refereeUserId is UNIQUE, so a
 *    second call for the same referee silently returns the pre-existing row.
 *  - Self-referral guard: returns null when the link owner is the referee.
 *  - Inactive link guard: returns null when the link no longer exists or is
 *    inactive.
 *
 * Returns the referrals row (new or pre-existing), or null on guard failure.
 */
export interface BindReferralInput {
  refereeUserId: string
  linkId: string
  clickedAt?: Date | null
  refereeEmail?: string
  refereePhone?: string
  visitorId?: string
  ipHash?: string
  cfBotScore?: number
  /** What the fraud checks ask your app. */
  host: FraudHostStore
  /** Your settings for each check. A check that isn't named is on. */
  fraudConfig: Record<string, AdapterConfig>
  /** Incentive composition requires evaluated checks; ordinary signup keeps its existing policy. */
  requireScreening?: boolean
}

export async function bindReferralOnSignup(
  db: AttributionDb,
  args: BindReferralInput,
): Promise<Referral | null> {
  const requestedScreening = args.requireScreening
  if (requestedScreening !== undefined && typeof requestedScreening !== 'boolean') throw new FraudContextError('requireScreening')
  const requireScreening = requestedScreening === true
  const [link] = await db
    .select()
    .from(referralLinksTable)
    .where(eq(referralLinksTable.id, args.linkId))

  if (!link || !link.active) return null
  if (link.ownerUserId === args.refereeUserId) return null
  const parties = await fraudParties(args.host, { referrerUserId: link.ownerUserId, refereeUserId: args.refereeUserId })
  if (isSelfReferral(parties)) return null

  const { action } = await evaluateReferralSignup(db, args, requireScreening)

  if (action === 'block') {
    return null
  }

  const inserted = await db
    .insert(referralsTable)
    .values({
      referrerUserId: link.ownerUserId,
      refereeUserId: args.refereeUserId,
      linkId: link.id,
      kind: link.kind,
      status: 'pending',
      clickedAt: args.clickedAt ?? new Date(),
      quarantinedAt: action === 'hold' ? new Date() : null,
      // The check `ip-cluster` counts these.
      ipHashReferee: args.ipHash ?? null,
    })
    .onConflictDoNothing({ target: referralsTable.refereeUserId })
    .returning()

  if (inserted.length > 0) return inserted[0]!

  const [existing] = await db
    .select()
    .from(referralsTable)
    .where(eq(referralsTable.refereeUserId, args.refereeUserId))
  return existing ?? null
}
