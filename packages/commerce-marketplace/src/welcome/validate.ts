import { normalizeWelcomePolicy } from './policy.js'
export { sourceIdentity } from './identity.js'
import type { Actor } from '@openprim/util/actor'
import type { Caller } from '../caller.js'
import { isProgramConversionError } from '../conversions/errors.js'
import * as base from '../conversions/validate.js'
import { ReferralWelcomeError } from './errors.js'
import type { FreezeSignupReferralInput, IssueReferralWelcomeInput, ReferralWelcomePolicy, ReviewReferralWelcomeInput, WelcomeSignupFacts, WelcomeTarget } from './types.js'

function caller<T>(work: () => T): T {
  try { return work() }
  catch (error) {
    if (isProgramConversionError(error)) throw new ReferralWelcomeError('WELCOME_INVALID_INPUT', error.field)
    throw error
  }
}
export function actor(value: Actor): Caller { return caller(() => base.actor(value)) }
/** Who reviewed is saved, so it has to be a person. */
export function reviewerId(actor: Caller): string { return caller(() => base.uuid(actor.userId, 'actor.userId')) }
export function target(value: WelcomeTarget): WelcomeTarget {
  return caller(() => {
    base.object(value, 'target')
    return { userId: base.uuid(value.userId, 'userId'), programKey: base.programKey(value.programKey) }
  })
}
export function policy(value: ReferralWelcomePolicy): ReferralWelcomePolicy {
  return caller(() => normalizeWelcomePolicy(value))
}
export function issue(value: IssueReferralWelcomeInput): IssueReferralWelcomeInput {
  return caller(() => {
    base.object(value, 'input')
    return { userId: base.uuid(value.userId, 'userId'), policy: policy(value.policy) }
  })
}
export function review(value: ReviewReferralWelcomeInput): ReviewReferralWelcomeInput {
  return caller(() => {
    base.object(value, 'input')
    return { grantId: base.uuid(value.grantId, 'grantId'), operationId: base.identifier(value.operationId, 'operationId'),
      action: base.choice<'retry' | 'reject'>(value.action, ['retry', 'reject'], 'action'), reason: base.text(value.reason, 'reason', 500) }
  })
}
export function signup(value: WelcomeSignupFacts): WelcomeSignupFacts {
  base.object(value, 'signup')
  const result: WelcomeSignupFacts = {
    userId: base.uuid(value.userId, 'userId'), signupEventId: base.identifier(value.signupEventId, 'signupEventId'),
    createdAt: base.date(value.createdAt, 'createdAt'), receiptId: value.receiptId === null ? null : base.uuid(value.receiptId, 'receiptId'),
    visitorRef: value.visitorRef === null ? null : base.visitor(value.visitorRef), email: base.text(value.email, 'email', 320),
    phone: value.phone === null ? null : value.phone === '' ? '' : base.text(value.phone, 'phone', 64),
    cfBotScore: value.cfBotScore,
  }
  if (result.receiptId !== null && result.visitorRef === null) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
  if (result.cfBotScore !== null && (typeof result.cfBotScore !== 'number' || !Number.isFinite(result.cfBotScore)
    || result.cfBotScore < 0 || result.cfBotScore > 99)) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
  return result
}

export function signupFreeze(value: FreezeSignupReferralInput): FreezeSignupReferralInput {
  return caller(() => {
    base.object(value, 'input')
    return { checkoutId: base.identifier(value.checkoutId, 'checkoutId'), buyerUserId: base.uuid(value.buyerUserId, 'buyerUserId'), programKey: base.programKey(value.programKey) }
  })
}
