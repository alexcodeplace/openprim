import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { sql } from 'drizzle-orm'
import { ProgramProvider, usePrograms, reviveProgramWorkspace, ProgramBindingError } from '@openprim/affiliate-react'
import { enrollAffiliate, getAffiliateEnrollment, createProgramLink, listProgramLinks, recordProgramClick } from '@openprim/commerce-marketplace/programs'
import { freezeProgramConversion, reconcileProgramConversion, listProgramConversions } from '@openprim/commerce-marketplace/conversions'
import { issueReferralWelcome, getReferralWelcome } from '@openprim/commerce-marketplace/welcome'
import { reviewedPayoutsDbSchema, migrateReviewedPayoutFunding, requestReviewedPayoutInTransaction,
  cancelReviewedPayoutInTransaction, getReviewedPayout } from '@openprim/affiliate/payouts'
import { getAccountBalance, setAccountStatus } from '@openprim/ledger/accounts'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { schema as welcomeSchema, prepareWelcome, register, policy, deps as welcomeDeps } from '../../commerce-marketplace/tools/welcome-proof-source.mjs'
import { addUser, addPurchase, setPaid, setConfirmed, reader, fraudHost } from '../../commerce-marketplace/tools/conversion-proof-source.mjs'

const schema = { ...welcomeSchema, ...reviewedPayoutsDbSchema }
const harness = await startNativeProofDatabase(schema, async db => {
  await prepareWelcome(db)
  await db.execute(sql`CREATE TABLE affiliate_entries (entry_id uuid PRIMARY KEY REFERENCES ledger_entries(id))`)
  await db.execute(sql`CREATE TABLE affiliate_payouts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
    enrollment_id uuid NOT NULL REFERENCES affiliate_enrollments(id), amount_agorot bigint NOT NULL,
    status text NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(), approved_at timestamptz,
    approved_by_user_id uuid, processing_at timestamptz, paid_at timestamptz, failed_at timestamptz,
    failure_reason text, stripe_transfer_id text UNIQUE, stripe_payout_id text UNIQUE,
    idempotency_key text NOT NULL UNIQUE, ledger_entry_id uuid UNIQUE REFERENCES affiliate_entries(entry_id)
  )`)
  await db.execute(sql`CREATE UNIQUE INDEX affiliate_payouts_one_active_idx ON affiliate_payouts(user_id) WHERE status IN ('requested','approved','processing')`)
  await db.execute(sql`CREATE TABLE affiliate_payout_transfers (
    payout_id uuid PRIMARY KEY REFERENCES affiliate_payouts(id), provider text NOT NULL, currency text NOT NULL,
    recipient_kind text NOT NULL, recipient_id text NOT NULL, state text NOT NULL DEFAULT 'ready', provider_ref text,
    approval_mode text, approved_by text, approved_at timestamptz, attempted_at timestamptz, checked_at timestamptz,
    error_code text, UNIQUE(provider,provider_ref)
  )`)
  await migrateReviewedPayoutFunding(db)
})
const { db } = harness
const wire = value => JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item))
const programs = [
  { programKey: 'partners', kind: 'affiliate', currency: 'USD', accountPurpose: 'affiliate-cash', accountKind: 'cash', termsVersion: 'native-terms' },
  { programKey: 'friends', kind: 'referral', currency: 'USD', accountPurpose: 'referral-credit', accountKind: 'credit', termsVersion: 'referral-v1' },
]
try {
  const referrer = await addUser(db), seller = await addUser(db)
  await db.transaction(tx => enrollAffiliate(tx, { userId: referrer, capabilities: [] }, { accepted: true, termsVersion: 'native-terms' }))
  const linkInput = { operationId: 'native-partner-link', programKey: 'partners', kind: 'affiliate', targetPath: '/products/original' }
  const link = await db.transaction(tx => createProgramLink(tx, { userId: referrer, capabilities: [] }, linkInput))
  assert.deepEqual(await db.transaction(tx => createProgramLink(tx, { userId: referrer, capabilities: [] }, linkInput)), link)
  const registration = await register(db, referrer)
  const grant = await db.transaction(tx => issueReferralWelcome(tx, welcomeDeps, { userId: registration.userId, capabilities: [] }, { userId: registration.userId, policy: policy() }))
  assert.equal(grant.bindingState, 'accepted'); assert.equal(grant.incentiveState, 'issued')
  const buyerWorkspace = { ownerUserId: registration.userId, programs, enrollment: null, links: { items: [], nextCursor: null },
    conversions: { items: [], nextCursor: null }, welcomes: [grant], balances: [], payouts: [] }
  assert.deepEqual(reviveProgramWorkspace(wire(buyerWorkspace)), buyerWorkspace)
  assert.equal(await getReferralWelcome(db, { userId: referrer, capabilities: [] }, { userId: registration.userId, programKey: 'friends' }), null)

  const late = await register(db, referrer)
  await db.execute(sql`UPDATE conversion_proof_user SET created_at=created_at-interval '2 days' WHERE id=${late.userId}::uuid`)
  const excluded = await db.transaction(tx => issueReferralWelcome(tx, welcomeDeps, { userId: late.userId, capabilities: [] }, { userId: late.userId, policy: policy() }))
  assert.equal(excluded.reason, 'SIGNUP_WINDOW_EXPIRED')
  assert.equal(excluded.bindingState, 'excluded')
  assert.equal(excluded.promotionId, null)
  assert.ok(excluded.expiresAt < excluded.createdAt)
  const lateWorkspace = { ...buyerWorkspace, ownerUserId: late.userId, welcomes: [excluded] }
  assert.deepEqual(reviveProgramWorkspace(wire(lateWorkspace)), lateWorkspace)

  const visitorRef = `native_browser_${crypto.randomUUID()}`
  const click = await db.transaction(tx => recordProgramClick(tx, { code: link.code, visitorRef, operationId: 'native-click', windowSeconds: 86400,
    security: { ipHash: '0123456789abcdef', refererUrl: 'https://publisher.example/article', userAgent: 'NativeBrowser', country: 'US',
      secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
      settings: { allowedCountries: ['US'], brandKeywordBlocklist: [], disallowedRefererHosts: [], couponDomains: [] } } }))
  assert.equal(click.accepted, true)
  await addPurchase(db, 'native-browser-purchase', registration.userId, seller)
  const frozen = await db.transaction(tx => freezeProgramConversion(tx, { source: reader, commission: { resolve: input => input.amountPaidMinor / 10n } },
    { checkoutId: 'native-browser-purchase', buyerUserId: registration.userId, receiptId: click.receiptId, visitorRef,
      policy: { programKey: 'partners', version: 'native-v1', kind: 'affiliate', currency: 'USD', attributionModel: 'last-click',
        firstPurchaseOnly: false, maxOrdersPerBuyer: 2, earningWindowSeconds: 86400, accountPurpose: 'affiliate-cash',
        accountKind: 'cash', maturityAnchor: 'paid', holdSeconds: 0, withdrawalAnchor: 'confirmed', withdrawalDelaySeconds: 0 } }))
  await setPaid(db, 'native-browser-purchase'); await setConfirmed(db, 'native-browser-purchase')
  const conversion = await db.transaction(tx => reconcileProgramConversion(tx, { source: reader, fraudHost, fraudConfig: {} },
    { conversionId: frozen.id, checkoutId: frozen.checkoutId, buyerUserId: registration.userId }))
  assert.equal(conversion.creditedMinor, 199n)
  const account = { accountId: conversion.accountId, ownerRef: referrer }
  const funding = { kind: 'account', ...account }
  const request = { payoutId: crypto.randomUUID(), funding, amountMinor: 50n, currency: 'USD', provider: 'native-provider',
    recipient: { kind: 'account', id: 'verified_destination' }, minimumMinor: 1n }
  const payout = await db.transaction(tx => requestReviewedPayoutInTransaction(tx, request))
  assert.deepEqual(await db.transaction(tx => requestReviewedPayoutInTransaction(tx, request)), payout)
  await db.transaction(tx => setAccountStatus(tx, account, 'frozen'))
  let current = { ownerUserId: referrer, programs,
    enrollment: await getAffiliateEnrollment(db, { userId: referrer, capabilities: [] }, referrer),
    links: await listProgramLinks(db, { userId: referrer, capabilities: [] }, { ownerUserId: referrer, limit: 100 }),
    conversions: await listProgramConversions(db, { userId: referrer, capabilities: [] }, { ownerUserId: referrer, limit: 100 }),
    welcomes: [], balances: [await getAccountBalance(db, account)], payouts: [await getReviewedPayout(db, funding, request.payoutId)] }
  assert.equal(current.balances[0].maturedMinor, 149n)
  assert.deepEqual(reviveProgramWorkspace(wire(current)), current)
  let calls = 0
  const noMountOperation = async () => { calls++; throw new Error('SSR must not perform an operation') }
  const client = { read: noMountOperation, enroll: noMountOperation, createLink: noMountOperation, setLinkActive: noMountOperation,
    requestPayout: noMountOperation, cancelPayout: noMountOperation, mature: noMountOperation }
  function Surface() { const state = usePrograms(); return createElement('p', { role: 'status' }, `${state.data.enrollment.status}:${state.data.balances[0].maturedMinor}:${state.data.payouts[0].state}`) }
  const html = renderToString(createElement(ProgramProvider, { client, userId: referrer, scopeKey: 'native-owner', initialData: current }, createElement(Surface)))
  assert.ok(html.includes('active:149:ready')); assert.equal(calls, 0)
  assert.throws(() => reviveProgramWorkspace({ ...wire(current), ownerUserId: registration.userId }), ProgramBindingError)
  await db.transaction(tx => cancelReviewedPayoutInTransaction(tx, { payoutId: request.payoutId, funding }))
  current = { ...current, balances: [await getAccountBalance(db, account)], payouts: [await getReviewedPayout(db, funding, request.payoutId)] }
  assert.equal(current.balances[0].maturedMinor, 199n)
  assert.equal(reviveProgramWorkspace(wire(current)).payouts[0].state, 'cancelled')
  console.log('SMOKE PASS: affiliate-react compiled public exports, actual signup incentive, native conversion/account/payout replay, frozen projections, customer coupon privacy and SSR without requests')
} finally { await harness.stop() }
