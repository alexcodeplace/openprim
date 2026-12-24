/** Reviewed payouts: one source-scoped reservation/approval, external I/O, then verified resolution. */
import { and, eq, inArray, ne } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction, type Querier, type TransactionalDatabase } from '@openprim/db'
import { assertPayoutRequest, payoutRequestKey, PayoutError, type PayoutOutcome, type PayoutProvider } from '@openprim/billing/payouts'
import { affiliatePayoutsTable, affiliatePayoutTransfersTable } from './schema.js'
import { assertFundingReady, consumeFunding, fundingPredicate, lockFunding, payoutPredicate, reserveFunding, restoreFunding } from './payouts/funding.js'
import { checkFunding, checkReplay, copyFunding, copyRequest, one, payoutId, providerRequest, snapshot, storedFunding,
  type CancelReviewedPayoutInput, type PayoutRow, type ReconcileReviewedPayoutInput, type RequestReviewedPayoutInput,
  type ReviewedPayout, type ReviewedPayoutFunding, type ReviewedPayoutsDbSchema, type ReviewedPayoutPreflight, type SendReviewedPayoutInput } from './payouts/types.js'

export type { PayoutApproval, ReviewedPayoutFunding, ReviewedPayout, RequestReviewedPayoutInput, SendReviewedPayoutInput,
  ReconcileReviewedPayoutInput, CancelReviewedPayoutInput, ReviewedPayoutsDbSchema, ReviewedPayoutPreflight } from './payouts/types.js'
export { reviewedPayoutsDbSchema } from './payouts/types.js'
export { adoptOldPayouts, type AdoptedPayouts } from './payouts/adopt.js'
export { migrateReviewedPayoutFunding, PayoutFundingMigrationError, isPayoutFundingMigrationError } from './payouts/migrate.js'

type Schema = ReviewedPayoutsDbSchema

async function load<S extends Schema>(db: Querier<S>, id: string, lock = false): Promise<PayoutRow> {
  const query = db.select({ payout: affiliatePayoutsTable, transfer: affiliatePayoutTransfersTable })
    .from(affiliatePayoutsTable).innerJoin(affiliatePayoutTransfersTable, eq(affiliatePayoutTransfersTable.payoutId, affiliatePayoutsTable.id))
    .where(eq(affiliatePayoutsTable.id, id)).limit(1)
  const [row] = await (lock ? query.for('update') : query)
  if (!row) throw new PayoutError('PAYOUT_NOT_FOUND')
  return row
}

/** Initial read discovers immutable source identity only; effects require reloading under both locks. */
async function lockRow<S extends Schema>(tx: PostgresTransaction<S>, id: string): Promise<PayoutRow> {
  const initial = await load(tx, id)
  const funding = storedFunding(initial.payout)
  await lockFunding(tx, funding)
  const row = await load(tx, id, true)
  checkFunding(storedFunding(row.payout), funding)
  return row
}

function checkProvider(row: PayoutRow, provider: PayoutProvider): void {
  if (row.transfer.provider !== provider.provider) throw new PayoutError('PAYOUT_PROVIDER_MISMATCH')
}

/** Host supplies authenticated funding identity and server policy. Inputs are copied before awaiting. */
export async function requestReviewedPayout<S extends Schema>(db: TransactionalDatabase<S>, input: RequestReviewedPayoutInput): Promise<ReviewedPayout> {
  const request = copyRequest(input)
  return db.transaction(tx => requestReviewedPayoutInTransaction(tx, request))
}

/** Compose the original request and funding reservation with caller-owned linkage atomically. */
export async function requestReviewedPayoutInTransaction<S extends Schema>(tx: PostgresTransaction<S>, input: RequestReviewedPayoutInput): Promise<ReviewedPayout> {
  getTransactionIdentity(tx)
  const request = copyRequest(input)
  const funding = request.funding
  return tx.transaction(async tx => {
    await lockFunding(tx, funding)
    const [existing] = await tx.select({ id: affiliatePayoutsTable.id }).from(affiliatePayoutsTable).where(eq(affiliatePayoutsTable.id, request.payoutId))
    if (existing) { const row = await load(tx, request.payoutId, true); checkReplay(row, request); return snapshot(row) }
    const [active] = await tx.select({ id: affiliatePayoutsTable.id }).from(affiliatePayoutsTable)
      .where(and(fundingPredicate(funding), inArray(affiliatePayoutsTable.status, ['requested', 'approved', 'processing']))).limit(1)
    if (active) throw new PayoutError('PAYOUT_INVALID_STATE')
    const [created] = await tx.insert(affiliatePayoutsTable).values({ id: request.payoutId,
      ...(funding.kind === 'affiliate' ? { userId: funding.ownerId, enrollmentId: funding.enrollmentId }
        : { fundingAccountId: funding.accountId, fundingOwnerRef: funding.ownerRef }),
      amountAgorot: request.amountMinor, status: 'requested', idempotencyKey: payoutRequestKey(request.payoutId),
    }).onConflictDoNothing({ target: affiliatePayoutsTable.id }).returning({ id: affiliatePayoutsTable.id })
    if (!created) {
      const row = await load(tx, request.payoutId)
      checkReplay(row, request)
      return snapshot(row)
    }
    one(await tx.insert(affiliatePayoutTransfersTable).values({ payoutId: request.payoutId, provider: request.provider, currency: request.currency,
      recipientKind: request.recipient.kind, recipientId: request.recipient.id }).returning({ id: affiliatePayoutTransfersTable.payoutId }))
    await reserveFunding(tx, request)
    return snapshot(await load(tx, request.payoutId))
  })
}

function approvalActor(input: SendReviewedPayoutInput): string | null {
  if (input.approval?.kind === 'automatic') {
    if (input.automaticEnabled !== true) throw new PayoutError('PAYOUT_AUTOMATION_DISABLED')
    return null
  }
  const actor = input.approval?.kind === 'manual' ? input.approval.actorId : undefined
  if (typeof actor !== 'string' || actor.length < 1 || actor.length > 200 || /[\x00-\x20]/.test(actor)) throw new PayoutError('PAYOUT_APPROVAL_REQUIRED')
  return actor
}

/** Validate and copy provider values before waiting for local persistence locks. */
function outcome(value: PayoutOutcome): PayoutOutcome {
  const invalid = (): PayoutOutcome => ({ status: 'unknown', code: 'PAYOUT_INVALID_RESPONSE' })
  if (!value || typeof value !== 'object' || !['submitted', 'pending', 'paid', 'failed', 'unknown'].includes(value.status)) return invalid()
  const ref = value.providerRef
  if (ref !== undefined && (typeof ref !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(ref))) return invalid()
  const code = 'code' in value ? value.code : undefined
  if (code !== undefined && (typeof code !== 'string' || !/^[A-Z0-9_:-]{1,100}$/.test(code))) return invalid()
  if (value.status === 'failed' || value.status === 'unknown') {
    return code ? { status: value.status, ...(ref ? { providerRef: ref } : {}), code } : invalid()
  }
  if (!ref) return invalid()
  if (value.status === 'paid') return { status: 'paid', providerRef: ref }
  return { status: value.status, providerRef: ref, ...(code ? { code } : {}) }
}

async function record<S extends Schema>(tx: PostgresTransaction<S>, row: PayoutRow, result: PayoutOutcome, ref: string | null): Promise<ReviewedPayout> {
  const id = row.payout.id
  one(await tx.update(affiliatePayoutTransfersTable).set({ state: result.status, providerRef: ref, checkedAt: new Date(), errorCode: 'code' in result ? result.code ?? null : null })
    .where(eq(affiliatePayoutTransfersTable.payoutId, id)).returning({ id: affiliatePayoutTransfersTable.payoutId }))
  if (result.status === 'paid') {
    one(await tx.update(affiliatePayoutsTable).set({ status: 'paid', paidAt: new Date() }).where(payoutPredicate(row)).returning({ id: affiliatePayoutsTable.id }))
    await consumeFunding(tx, row)
  } else if (result.status === 'failed') {
    one(await tx.update(affiliatePayoutsTable).set({ status: 'failed', failedAt: new Date(), failureReason: result.code }).where(payoutPredicate(row)).returning({ id: affiliatePayoutsTable.id }))
    await restoreFunding(tx, row)
  }
  return snapshot(await load(tx, id))
}

/** The state of a payout whose funds were given back because it was thought not to have been sent. */
const RELEASED = 'PAYOUT_NOT_SENT', SENT_AFTER_RELEASE = 'PAYOUT_SENT_AFTER_RELEASE'

/** The reference of a payout. A server of an earlier version may have saved the transfer in the old column. */
const referenceOf = (row: PayoutRow): string | null => row.transfer.providerRef ?? row.payout.stripeTransferId

async function apply<S extends Schema>(db: TransactionalDatabase<S>, id: string, value: PayoutOutcome, manualReference = false): Promise<ReviewedPayout> {
  const result = outcome(value)
  let paidTwice = false
  const applied = await db.transaction(async tx => {
    const row = await lockRow(tx, id)
    if (manualReference && result.providerRef) {
      // Transfers of earlier versions don't name their payout, so one with the same amount could be taken for this one.
      const [other] = await tx.select({ id: affiliatePayoutsTable.id }).from(affiliatePayoutsTable)
        .where(and(eq(affiliatePayoutsTable.stripeTransferId, result.providerRef), ne(affiliatePayoutsTable.id, id))).limit(1)
      if (other) throw new PayoutError('PAYOUT_INVALID_STATE')
    }
    // A supplied reference counts only once the provider has confirmed that it belongs to this payout.
    if (row.transfer.state === 'failed' && row.transfer.errorCode === RELEASED && result.status !== 'failed' && result.providerRef
      && !(manualReference && result.status === 'unknown')) {
      // Kept on record: the money went out although its funds are available again. An administrator has to settle that.
      one(await tx.update(affiliatePayoutTransfersTable).set({ providerRef: result.providerRef, checkedAt: new Date(), errorCode: SENT_AFTER_RELEASE })
        .where(eq(affiliatePayoutTransfersTable.payoutId, id)).returning({ id: affiliatePayoutTransfersTable.payoutId }))
      paidTwice = true
      return snapshot(await load(tx, id))
    }
    if (['paid', 'failed', 'cancelled'].includes(row.transfer.state)) return snapshot(row)
    if (row.payout.status !== 'processing') throw new PayoutError('PAYOUT_INVALID_STATE')
    // An administrator-supplied reference is bound only after the provider verifies the tuple.
    const ref = manualReference && result.status === 'unknown' ? row.transfer.providerRef : result.providerRef ?? row.transfer.providerRef
    if (row.transfer.providerRef && ref !== row.transfer.providerRef && !(manualReference && row.transfer.state === 'unknown')) throw new PayoutError('PAYOUT_INVALID_RESPONSE')
    return record(tx, row, result, ref)
  })
  if (paidTwice) throw new PayoutError(SENT_AFTER_RELEASE)
  return applied
}

/** Host MUST authenticate a current administrator before constructing manual approval. */
export async function sendReviewedPayout<S extends Schema>(db: TransactionalDatabase<S>, provider: PayoutProvider, input: SendReviewedPayoutInput, preflight?: ReviewedPayoutPreflight<S>): Promise<ReviewedPayout> {
  if (!input || typeof input !== 'object') throw new PayoutError('PAYOUT_INVALID_INPUT')
  const id = payoutId(input.payoutId)
  const actor = approvalActor(input)
  const approvalMode = input.approval.kind
  let check: ReviewedPayoutPreflight<S>['check'] | undefined
  if (preflight !== undefined) {
    if (!preflight || typeof preflight !== 'object' || Array.isArray(preflight) || typeof preflight.check !== 'function') throw new PayoutError('PAYOUT_INVALID_INPUT')
    check = preflight.check.bind(preflight)
  }
  const claim = await db.transaction(async tx => {
    const row = await lockRow(tx, id)
    checkProvider(row, provider)
    if (row.transfer.state !== 'ready') return { send: false as const, row }
    if (row.payout.status !== 'requested') throw new PayoutError('PAYOUT_INVALID_STATE')
    assertPayoutRequest(providerRequest(row))
    await provider.checkPayout?.(providerRequest(row))
    if (check) await check(tx, snapshot(row))
    await assertFundingReady(tx, row)
    const now = new Date()
    one(await tx.update(affiliatePayoutTransfersTable).set({ state: 'submitting', approvedBy: actor, approvalMode, approvedAt: now, attemptedAt: now })
      .where(and(eq(affiliatePayoutTransfersTable.payoutId, id), eq(affiliatePayoutTransfersTable.state, 'ready'))).returning({ id: affiliatePayoutTransfersTable.payoutId }))
    one(await tx.update(affiliatePayoutsTable).set({ status: 'processing', approvedAt: now, processingAt: now })
      .where(and(payoutPredicate(row), eq(affiliatePayoutsTable.status, 'requested'))).returning({ id: affiliatePayoutsTable.id }))
    return { send: true as const, row }
  })
  if (!claim.send) return snapshot(claim.row)
  let result: PayoutOutcome
  try { result = await provider.submitPayout(providerRequest(claim.row)) }
  catch { result = { status: 'unknown', code: 'PAYOUT_SUBMISSION_UNCERTAIN' } }
  return apply(db, id, result)
}

/** Safe for status jobs: every branch is read-only at the provider, never a POST retry. */
export async function reconcileReviewedPayout<S extends Schema>(db: TransactionalDatabase<S>, provider: PayoutProvider, input: ReconcileReviewedPayoutInput): Promise<ReviewedPayout> {
  if (!input || typeof input !== 'object') throw new PayoutError('PAYOUT_INVALID_INPUT')
  const id = payoutId(input.payoutId)
  const suppliedRef = input.providerRef
  if (suppliedRef !== undefined && (typeof suppliedRef !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(suppliedRef))) throw new PayoutError('PAYOUT_INVALID_INPUT')
  const row = await load(db, id)
  checkProvider(row, provider)
  // A released payout can still turn out to have been sent.
  const released = row.transfer.state === 'failed' && row.transfer.errorCode === RELEASED && suppliedRef !== undefined
  if (!released && ['ready', 'paid', 'failed', 'cancelled'].includes(row.transfer.state)) return snapshot(row)
  const ref = suppliedRef ?? referenceOf(row)
  if (!ref) {
    // The answer to the submission never came. A provider that knows our own ID can tell whether it went out.
    const found = await provider.findPayout?.(providerRequest(row)).catch(() => null)
    return found ? apply(db, id, found) : snapshot(row)
  }
  if (suppliedRef && row.transfer.providerRef && suppliedRef !== row.transfer.providerRef && row.transfer.state !== 'unknown') throw new PayoutError('PAYOUT_INVALID_STATE')
  let result: PayoutOutcome
  try { result = await provider.readPayout(providerRequest(row), ref) }
  catch { result = { status: 'unknown', code: 'PAYOUT_RECONCILIATION_UNCERTAIN' } }
  return apply(db, id, result, suppliedRef !== undefined)
}

/** Leaves a submission that is still running, and the provider's own records, ample time. */
const RELEASE_AFTER_MS = 24 * 60 * 60_000

/**
 * Gives the funds of a payout back, a day after a submission that left no provider reference. The host MUST authenticate an
 * administrator who has checked at the provider that no payout with this id exists: if one does, the money is paid twice.
 * Look it up by `payoutRequestKey(payoutId)`, and one from `adoptOldPayouts` by account, amount and date. When it does exist, pass its
 * reference to `reconcileReviewedPayout` instead. If that happens only after the release, the reference is stored and
 * `PAYOUT_SENT_AFTER_RELEASE` is thrown. A payout that comes back unchanged was not confirmed by the provider: check the reference and
 * try again.
 */
export async function releaseUnsentPayout<S extends Schema>(db: TransactionalDatabase<S>, input: { payoutId: string }): Promise<ReviewedPayout> {
  if (!input || typeof input !== 'object') throw new PayoutError('PAYOUT_INVALID_INPUT')
  const id = payoutId(input.payoutId)
  return db.transaction(async tx => {
    const row = await lockRow(tx, id)
    const { state, attemptedAt } = row.transfer
    if (state === 'failed') return snapshot(row)
    if ((state !== 'submitting' && state !== 'unknown') || referenceOf(row) !== null || row.payout.status !== 'processing'
      || attemptedAt === null || Date.now() - attemptedAt.getTime() < RELEASE_AFTER_MS) throw new PayoutError('PAYOUT_INVALID_STATE')
    return record(tx, row, { status: 'failed', code: RELEASED }, null)
  })
}

/** Only an unsent request can be cancelled. The caller supplies the authenticated funding owner. */
export async function cancelReviewedPayout<S extends Schema>(db: TransactionalDatabase<S>, input: CancelReviewedPayoutInput): Promise<ReviewedPayout> {
  if (!input || typeof input !== 'object') throw new PayoutError('PAYOUT_INVALID_INPUT')
  const request = { payoutId: payoutId(input.payoutId), funding: copyFunding(input.funding) }
  return db.transaction(tx => cancelReviewedPayoutInTransaction(tx, request))
}

/** The original no-provider cancellation shares the caller's transaction and rollback boundary. */
export async function cancelReviewedPayoutInTransaction<S extends Schema>(tx: PostgresTransaction<S>, input: CancelReviewedPayoutInput): Promise<ReviewedPayout> {
  getTransactionIdentity(tx)
  if (!input || typeof input !== 'object') throw new PayoutError('PAYOUT_INVALID_INPUT')
  const id = payoutId(input.payoutId)
  const funding = copyFunding(input.funding)
  return tx.transaction(async tx => {
    // Refuse a foreign owner before locking their source; reload after the source lock for effects.
    const initial = await load(tx, id)
    checkFunding(storedFunding(initial.payout), funding)
    await lockFunding(tx, funding)
    const row = await load(tx, id, true)
    checkFunding(storedFunding(row.payout), funding)
    if (row.transfer.state === 'cancelled') return snapshot(row)
    if (row.transfer.state !== 'ready' || row.payout.status !== 'requested') throw new PayoutError('PAYOUT_ALREADY_SENT')
    one(await tx.update(affiliatePayoutsTable).set({ status: 'cancelled' })
      .where(and(payoutPredicate(row), eq(affiliatePayoutsTable.status, 'requested'))).returning({ id: affiliatePayoutsTable.id }))
    one(await tx.update(affiliatePayoutTransfersTable).set({ state: 'cancelled', checkedAt: new Date() })
      .where(and(eq(affiliatePayoutTransfersTable.payoutId, id), eq(affiliatePayoutTransfersTable.state, 'ready'))).returning({ id: affiliatePayoutTransfersTable.payoutId }))
    await restoreFunding(tx, row)
    return snapshot(await load(tx, id))
  })
}

/** Exact funding scope is applied before loading the existing immutable payout projection. */
export async function getReviewedPayout<S extends Schema>(q: Querier<S>, source: ReviewedPayoutFunding, idValue: string): Promise<ReviewedPayout> {
  const funding = copyFunding(source), id = payoutId(idValue)
  const [found] = await q.select({ id: affiliatePayoutsTable.id }).from(affiliatePayoutsTable)
    .where(and(eq(affiliatePayoutsTable.id, id), fundingPredicate(funding))).limit(1)
  if (!found) throw new PayoutError('PAYOUT_NOT_FOUND')
  const row = await load(q, found.id)
  checkFunding(storedFunding(row.payout), funding)
  return snapshot(row)
}
