import { FraudContextError } from './errors.js'

/** What your app knows about one user. Say null for what it doesn't know. */
export interface FraudUser {
  id: string
  /** A hash of the confirmed phone number. The same number has to give the same text. */
  phoneIndex: string | null
  /** The address as `canonicalizeEmail` writes it, or a hash of that. */
  emailIndex: string | null
  /** The fingerprint your payment provider gives for each saved card. */
  cardFingerprints: string[]
  /** The browser this user came with. Only the programs in `@openprim/commerce-marketplace` ask for it. */
  visitorRef?: string | null
}

export interface LinkStats {
  clicks: number
  conversions: number
}

/** What the fraud checks ask your app. They always need `users`, and each other function only while the check named with it is on. */
export interface FraudHostStore {
  /** The users with these IDs, in any order. Leave out those that don't exist. */
  users(ids: string[]): Promise<FraudUser[]>
  /** `email-canonical`: everybody with this address, which comes as `canonicalizeEmail` writes it. */
  userIdsWithEmail?(email: string): Promise<string[]>
  /** `payment-instrument`: everybody who saved this card. */
  userIdsWithCard?(fingerprint: string): Promise<string[]>
  /** `email-catchall-domain`: how many accounts with an address at this domain are from the last hours. */
  signupsByDomain?(domain: string, hours: number): Promise<number>
  /** `velocity-conversion`: when this purchase was made. */
  purchasedAt?(purchaseId: string): Promise<Date | null>
  /** `velocity-conversion`: clicks and conversions on all links of this user in the last full days, without today. */
  linkStats?(userId: string, days: number): Promise<LinkStats>
}

/** Both sides of a referral. */
export interface FraudParties {
  referrer: FraudUser
  referee: FraudUser
}

/** Asks your app for both sides of a referral at once. A user it doesn't have comes back without phone, address and cards. */
export async function fraudParties(host: FraudHostStore, ids: { referrerUserId: string; refereeUserId: string }): Promise<FraudParties> {
  const asked = [...new Set([ids.referrerUserId, ids.refereeUserId])]
  const found: unknown = await host.users(asked)
  if (!Array.isArray(found)) throw new FraudContextError('users')
  const users = new Map(found.map((user: FraudUser) => [user.id, user]))
  // An ID in another spelling would look like a user without a phone, and no check would find anything.
  if ([...users.keys()].some((id) => !asked.includes(id))) throw new FraudContextError('users.id')
  const read = (id: string): FraudUser => {
    const user = users.get(id)
    if (!user) return { id, phoneIndex: null, emailIndex: null, cardFingerprints: [], visitorRef: null }
    if (user.phoneIndex === undefined) throw new FraudContextError('users.phoneIndex')
    if (user.emailIndex === undefined) throw new FraudContextError('users.emailIndex')
    if (!Array.isArray(user.cardFingerprints)) throw new FraudContextError('users.cardFingerprints')
    return { ...user, cardFingerprints: user.cardFingerprints.filter(Boolean) }
  }
  return { referrer: read(ids.referrerUserId), referee: read(ids.refereeUserId) }
}
