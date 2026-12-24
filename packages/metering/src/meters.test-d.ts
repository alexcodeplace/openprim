import type { TransactionalDatabase } from '@openprim/db'
import { createMetering, type EntitlementPolicy, type MeteringService, type meteringSchema, type SubjectRef } from './index.js'

declare const db: TransactionalDatabase<typeof meteringSchema>
declare const anyMeter: string
declare function policyFor(meter: string): Promise<EntitlementPolicy | null>

const subject = { tenantId: 'acme', account: 'acme' }
const work = async () => {}

/** Policies that you write yourself leave every text a meter, also when their `resolve` takes only certain names. */
export async function ownPolicies() {
  const policies = { resolve: (_subject: SubjectRef, meter: 'emails' | 'ai', _at: Date) => policyFor(meter) }
  const metering: MeteringService = createMetering({ db, policies })
  const inferred = createMetering({ db, policies })
  await inferred.use({ account: 'acme', meter: anyMeter, units: 1n, idempotencyKey: 'a' }, work)
  await inferred.reserve({ subject, meter: anyMeter, units: 1n, idempotencyKey: 'b', expiresAt: new Date() })
  await inferred.usage({ subject, meter: anyMeter, at: new Date() })
  await inferred.resolve(subject, anyMeter, new Date())

  class Policies {
    resolve(_subject: SubjectRef, meter: 'emails' | 'ai'): Promise<EntitlementPolicy | null> { return policyFor(meter) }
  }
  await createMetering({ db, policies: new Policies() }).use({ account: 'acme', meter: anyMeter, units: 1n, idempotencyKey: 'c' }, work)
  await createMetering<typeof meteringSchema>({ db, policies }).use({ account: 'acme', meter: anyMeter, units: 1n, idempotencyKey: 'd' }, work)
  return metering
}

/** Policies that say which meters there are, as `plans.monthlyLimits` does. */
export async function namedMeters(named: { '~meters': readonly ('emails' | 'ai')[]; resolve(subject: SubjectRef, meter: 'emails' | 'ai', at: Date): Promise<EntitlementPolicy | null> }) {
  const metering = createMetering({ db, policies: named })
  await metering.use({ account: 'acme', meter: 'emails', units: 1n, idempotencyKey: 'a' }, work)
  // @ts-expect-error there is no such meter
  await metering.use({ account: 'acme', meter: 'email', units: 1n, idempotencyKey: 'a' }, work)
}
