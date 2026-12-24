import { hash, hashText } from '../conversions/validate.js'
import type { ReferralWelcomePolicy, WelcomeSignupFacts } from './types.js'
export interface SignupIdentityFields {
  userId: string; signupEventId: string; createdAt: Date; receiptId: string | null; visitorHash: string | null
}
export function signupSourceHash(value: SignupIdentityFields): Promise<string> {
  return hash({ userId: value.userId, signupEventId: value.signupEventId, createdAt: value.createdAt,
    receiptId: value.receiptId, visitorHash: value.visitorHash })
}
export async function sourceIdentity(value: WelcomeSignupFacts): Promise<{ sourceHash: string; visitorHash: string | null }> {
  const visitorHash = value.visitorRef === null ? null : await hashText(value.visitorRef)
  const sourceHash = await signupSourceHash({ userId: value.userId, signupEventId: value.signupEventId,
    createdAt: value.createdAt, receiptId: value.receiptId, visitorHash })
  return { sourceHash, visitorHash }
}
export function welcomeRequestHash(sourceHash: string, policy: ReferralWelcomePolicy): Promise<string> {
  return hash({ sourceHash, policy })
}
