import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
import type { FreezeProgramConversionDependencies, ProgramConversionView } from '../conversions/types.js'
import { ProgramConversionError } from '../conversions/errors.js'
import { freezeWithEvidence } from '../conversions/freeze-kernel.js'
import { viewFor } from '../conversions/reads.js'
import { lockSignupGrantEvidence, readSignupGrantIdentity, signupConversionRequestHash } from '../conversions/signup-evidence.js'
import { ReferralWelcomeError, safely } from './errors.js'
import type { WelcomeDbSchema } from './schema.js'
import type { FreezeSignupReferralInput } from './types.js'
import * as validate from './validate.js'

/** Acquire the customer's original durable signup evidence, never a caller-supplied attribution verdict. */
export async function freezeSignupReferralConversion<S extends WelcomeDbSchema>(tx: PostgresTransaction<S>,
  deps: FreezeProgramConversionDependencies<S>, actorValue: Actor, inputValue: FreezeSignupReferralInput): Promise<ProgramConversionView> {
  getTransactionIdentity(tx)
  const actor = validate.actor(actorValue), input = validate.signupFreeze(inputValue)
  if (!actor.isAdmin && actor.userId !== input.buyerUserId) throw new ReferralWelcomeError('WELCOME_NOT_FOUND')
  if (!deps || !deps.commission || typeof deps.commission.resolve !== 'function') throw new ReferralWelcomeError('WELCOME_INVALID_INPUT', 'commission')
  const configured = { source: deps.source, commission: { resolve: deps.commission.resolve.bind(deps.commission) } }
  return safely(async () => {
    const initial = await readSignupGrantIdentity(tx, input.buyerUserId, input.programKey)
    if (!initial) throw new ReferralWelcomeError('WELCOME_NOT_FOUND')
    const requestHash = await signupConversionRequestHash(initial, input.checkoutId)
    return viewFor(actor, await freezeWithEvidence(tx, configured, { checkoutId: input.checkoutId, buyerUserId: input.buyerUserId,
      policy: initial.policy, requestHash, visitorHash: initial.visitorHash, signupGrantId: initial.id }, async scoped => {
      const evidence = await lockSignupGrantEvidence(scoped, initial.id, input.buyerUserId, input.programKey)
      if (await signupConversionRequestHash(evidence, input.checkoutId) !== requestHash || evidence.visitorHash !== initial.visitorHash
        || evidence.sourceHash !== initial.sourceHash) throw new ProgramConversionError('CONVERSION_CONFLICT')
      return evidence.disposition === 'rejected'
        ? { proof: evidence.proof, deniedReason: 'SIGNUP_BINDING_REJECTED' }
        : { proof: evidence.proof }
    }))
  })
}
