import type { ProgramEnrollment, ProgramLink, ProgramLinkPage } from '@openprim/commerce-marketplace/programs'
import type { ProgramConversion, ProgramConversionPage } from '@openprim/commerce-marketplace/conversions'
import type { ReferralWelcome } from '@openprim/commerce-marketplace/welcome'
import type { ReviewedPayout } from '@openprim/affiliate/payouts'
import type { AccountBalance } from '@openprim/ledger/accounts'
import type { ProgramDisplayPolicy, ProgramWorkspace } from './types.js'
import { invalid } from './errors.js'
import * as v from './value.js'

function policy(value: unknown): ProgramDisplayPolicy {
  const row = v.object(value)
  return { programKey: v.id(row.programKey, 64), kind: v.choice(row.kind, ['affiliate', 'referral']), currency: v.currency(row.currency),
    accountPurpose: v.text(row.accountPurpose, 64), accountKind: v.choice(row.accountKind, ['cash', 'credit']), termsVersion: v.text(row.termsVersion, 128) }
}
function enrollment(value: unknown, owner: string): ProgramEnrollment | null {
  if (value === null) return null
  const row = v.object(value), userId = v.uuid(row.userId)
  if (userId !== owner) invalid()
  return { id: v.uuid(row.id), userId, status: v.choice(row.status, ['active', 'suspended', 'revoked']),
    termsVersion: v.text(row.termsVersion, 128), termsAcceptedAt: v.date(row.termsAcceptedAt), enrolledAt: v.date(row.enrolledAt),
    suspendedAt: v.nullable(row.suspendedAt, v.date), suspensionReason: v.nullable(row.suspensionReason, value => v.text(value, 1000)) }
}
function link(value: unknown, owner: string, programs: ProgramDisplayPolicy[]): ProgramLink {
  const row = v.object(value), ownerUserId = v.uuid(row.ownerUserId), programKey = v.id(row.programKey, 64)
  const kind = v.choice(row.kind, ['affiliate', 'referral']), code = v.text(row.code, 32)
  if (ownerUserId !== owner || !/^[A-F0-9]{32}$/.test(code) || !programs.some(item => item.programKey === programKey && item.kind === kind)) invalid()
  return { id: v.uuid(row.id), ownerUserId, programKey, kind, code, targetPath: v.target(row.targetPath), active: v.flag(row.active), createdAt: v.date(row.createdAt) }
}
const conversionStates = ['frozen', 'waiting', 'held', 'credited', 'reversed', 'excluded', 'cancelled'] as const
const conversionReasons = ['NO_ATTRIBUTION', 'NO_ELIGIBLE_REWARD', 'SELF_REFERRAL', 'FIRST_PURCHASE_PENDING', 'NOT_FIRST_PURCHASE',
  'ORDER_LIMIT', 'EARNING_WINDOW_EXPIRED', 'MEMBERSHIP_INACTIVE', 'FRAUD_CONFIG_MISSING', 'FRAUD_HOLD', 'FRAUD_BLOCK',
  'CONFIRMATION_REQUIRED', 'FULL_REFUND', 'SIGNUP_BINDING_HELD', 'SIGNUP_BINDING_REJECTED'] as const
function conversion(value: unknown, owner: string, programs: ProgramDisplayPolicy[]): ProgramConversion {
  const row = v.object(value), beneficiaryUserId = v.uuid(row.beneficiaryUserId), programKey = v.id(row.programKey, 64)
  const kind = v.choice(row.kind, ['affiliate', 'referral']), currency = v.currency(row.currency)
  if (beneficiaryUserId !== owner || !programs.some(item => item.programKey === programKey && item.kind === kind && item.currency === currency)) invalid()
  const nominalMinor = v.money(row.nominalMinor), creditedMinor = v.money(row.creditedMinor), reversedMinor = v.money(row.reversedMinor)
  const accountId = v.nullable(row.accountId, v.uuid), creditId = v.nullable(row.creditId, v.uuid)
  const matureAt = v.nullable(row.matureAt, v.date), withdrawableAt = v.nullable(row.withdrawableAt, v.date)
  if (reversedMinor > creditedMinor || creditedMinor > nominalMinor || (creditedMinor > 0n
    ? accountId === null || creditId === null || matureAt === null : accountId !== null || creditId !== null || matureAt !== null || withdrawableAt !== null)) invalid()
  const signalCodes = v.array(row.signalCodes, 64).map(value => { const code = v.text(value, 100); if (!/^[A-Za-z0-9_:-]+$/.test(code)) invalid(); return code })
  return { id: v.uuid(row.id), checkoutId: v.text(row.checkoutId, 128), programKey, kind, beneficiaryUserId,
    state: v.choice(row.state, conversionStates), currency, nominalMinor, creditedMinor, reversedMinor,
    reason: v.nullable(row.reason, value => v.choice(value, conversionReasons)), signalCodes,
    accountId, creditId, matureAt, withdrawableAt, createdAt: v.date(row.createdAt) }
}
const welcomeReasons = ['NO_ATTRIBUTION', 'SIGNUP_WINDOW_EXPIRED', 'LATE_ATTRIBUTION', 'SELF_REFERRAL', 'REFERRAL_CONFLICT',
  'FRAUD_HOLD', 'FRAUD_BLOCK', 'INCENTIVE_EXPIRED', 'REVIEW_REJECTED'] as const
function welcome(value: unknown, owner: string, programs: ProgramDisplayPolicy[]): ReferralWelcome {
  const row = v.object(value), userId = v.uuid(row.userId), programKey = v.id(row.programKey, 64), currency = v.currency(row.currency)
  if (userId !== owner || !programs.some(item => item.programKey === programKey && item.kind === 'referral' && item.currency === currency)) invalid()
  const bindingState = v.choice(row.bindingState, ['accepted', 'held', 'excluded', 'rejected'])
  const incentiveState = v.choice(row.incentiveState, ['pending', 'issued', 'expired', 'none'])
  const promotionId = v.nullable(row.promotionId, v.uuid), promotionCode = v.nullable(row.promotionCode, value => v.text(value, 64))
  const promotionSealedAt = v.nullable(row.promotionSealedAt, v.date), createdAt = v.date(row.createdAt), expiresAt = v.date(row.expiresAt)
  const amountMinor = v.money(row.amountMinor)
  if (amountMinor === 0n || (incentiveState === 'issued'
    ? bindingState !== 'accepted' || promotionId === null || promotionCode === null || promotionSealedAt === null
    : promotionId !== null || promotionCode !== null || promotionSealedAt !== null)) invalid()
  if (bindingState === 'accepted' && !['issued', 'expired'].includes(incentiveState)) invalid()
  if (bindingState === 'held' && incentiveState !== 'pending') invalid()
  if (['excluded', 'rejected'].includes(bindingState) && incentiveState !== 'none') invalid()
  const beneficiaryUserId = v.nullable(row.beneficiaryUserId, v.uuid), referralId = v.nullable(row.referralId, v.uuid)
  // A held one doesn't name its referral to the customer.
  if ((bindingState === 'accepted' && referralId === null) || (['accepted', 'held'].includes(bindingState) && beneficiaryUserId === null)
    || (referralId !== null && beneficiaryUserId === null)) invalid()
  return { id: v.uuid(row.id), userId, programKey, beneficiaryUserId, referralId,
    bindingState, incentiveState, reason: v.nullable(row.reason, value => v.choice(value, welcomeReasons)), promotionId, promotionCode,
    promotionSealedAt, amountMinor, currency, expiresAt, createdAt }
}
function balance(value: unknown, owner: string, programs: ProgramDisplayPolicy[]): AccountBalance {
  const row = v.object(value), input = v.object(row.account)
  const account = { id: v.uuid(input.id), ownerRef: v.uuid(input.ownerRef), purpose: v.text(input.purpose, 64), currency: v.currency(input.currency),
    kind: v.choice(input.kind, ['cash', 'credit']), status: v.choice(input.status, ['active', 'frozen']), createdAt: v.date(input.createdAt) }
  if (account.ownerRef !== owner || !programs.some(item => item.accountPurpose === account.purpose && item.accountKind === account.kind && item.currency === account.currency)) invalid()
  const result: AccountBalance = { account, pendingMinor: v.money(row.pendingMinor), maturedMinor: v.money(row.maturedMinor),
    carriedDebtMinor: v.money(row.carriedDebtMinor), withdrawableMinor: v.money(row.withdrawableMinor), lifetimeEarnedMinor: v.money(row.lifetimeEarnedMinor) }
  if (account.kind === 'credit' && result.withdrawableMinor !== 0n) invalid()
  return result
}
function payout(value: unknown, owner: string, balances: AccountBalance[]): ReviewedPayout {
  const row = v.object(value), funding = v.object(row.funding), recipient = v.object(row.recipient), currency = v.currency(row.currency)
  if (funding.kind !== 'account' || v.uuid(funding.ownerRef) !== owner) invalid()
  const accountId = v.uuid(funding.accountId)
  if (!balances.some(item => item.account.id === accountId && item.account.kind === 'cash' && item.account.currency === currency)) invalid()
  const amountMinor = v.money(row.amountMinor)
  if (amountMinor === 0n) invalid()
  const state = v.choice(row.state, ['ready', 'submitting', 'submitted', 'pending', 'unknown', 'paid', 'failed', 'cancelled'])
  const providerRef = v.nullable(row.providerRef, value => v.text(value, 128))
  if (['submitted', 'pending', 'paid'].includes(state) && providerRef === null) invalid()
  const errorCode = v.nullable(row.errorCode, value => { const code = v.text(value, 100); if (!/^[A-Z0-9_:-]+$/.test(code)) invalid(); return code })
  return { payoutId: v.uuid(row.payoutId), funding: { kind: 'account', accountId, ownerRef: owner }, amountMinor, currency,
    provider: v.id(row.provider, 40), recipient: { kind: v.choice(recipient.kind, ['account', 'email']), id: v.text(recipient.id, 254) },
    state, providerRef, errorCode }
}
/** Revives only original public DTOs; no backend import, credential or earning algorithm enters the browser. */
export function reviveProgramWorkspace(value: unknown): ProgramWorkspace {
  const row = v.object(v.copied(value)), ownerUserId = v.uuid(row.ownerUserId)
  const programs = v.unique(v.array(row.programs, 32).map(policy), item => `${item.programKey}:${item.currency}`)
  const linksRow = v.object(row.links), conversionsRow = v.object(row.conversions)
  const links: ProgramLinkPage = { items: v.unique(v.array(linksRow.items).map(item => link(item, ownerUserId, programs)), item => item.id), nextCursor: v.cursor(linksRow.nextCursor) }
  const conversions: ProgramConversionPage = { items: v.unique(v.array(conversionsRow.items).map(item => conversion(item, ownerUserId, programs)), item => item.id), nextCursor: v.cursor(conversionsRow.nextCursor) }
  const balances = v.unique(v.array(row.balances).map(item => balance(item, ownerUserId, programs)), item => item.account.id)
  for (const item of conversions.items) {
    const found = balances.find(balance => balance.account.id === item.accountId)?.account
    if (found && !programs.some(program => program.programKey === item.programKey && program.kind === item.kind
      && program.currency === item.currency && found.currency === item.currency
      && program.accountPurpose === found.purpose && program.accountKind === found.kind)) invalid()
  }
  return { ownerUserId, programs, enrollment: enrollment(row.enrollment, ownerUserId), links, conversions,
    welcomes: v.unique(v.array(row.welcomes).map(item => welcome(item, ownerUserId, programs)), item => item.id), balances,
    payouts: v.unique(v.array(row.payouts).map(item => payout(item, ownerUserId, balances)), item => item.payoutId) }
}
