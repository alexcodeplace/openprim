export { freezeSignupReferralConversion } from './welcome/conversion.js'
/** Genuine signup referral grants and sealed recipient incentives; existing promotion/account modules own value. */
export { issueReferralWelcome } from './welcome/issue.js'
export { getReferralWelcome } from './welcome/rows.js'
export { reviewReferralWelcome } from './welcome/review.js'
export { pushWelcomeSchema } from './welcome/migrate.js'
export { welcomeGrant, welcomeReview, welcomeDbSchema } from './welcome/schema.js'
export type { WelcomeDbSchema } from './welcome/schema.js'
export { ReferralWelcomeError, isReferralWelcomeError } from './welcome/errors.js'
export type { ReferralWelcomeErrorCode } from './welcome/errors.js'
export type { ProgramActor } from './programs/types.js'
export type { WelcomeSignupFacts, WelcomeSignupReader, ReferralWelcomePolicy, WelcomePolicySettings,
  IssueReferralWelcomeInput, WelcomeDependencies, WelcomeBindingState, WelcomeIncentiveState,
  WelcomeReason, ReferralWelcome, WelcomeTarget, ReviewReferralWelcomeInput, FreezeSignupReferralInput } from './welcome/types.js'
