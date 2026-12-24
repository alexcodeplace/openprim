import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { resolveProgramAttribution } from '../programs/clicks.js'
import { programClick } from '../programs/schema.js'
import { invalid, ProgramConversionError } from './errors.js'
import { emptyProof, freezeWithEvidence } from './freeze-kernel.js'
import type { ProgramConversionsSchema } from './schema.js'
import type { FreezeProgramConversionDependencies, FreezeProgramConversionInput, ProgramConversion } from './types.js'
import * as validate from './validate.js'

/** Freeze the original protected purchase receipt before payment; its existing request preimage is unchanged. */
export async function freezeProgramConversion<S extends ProgramConversionsSchema>(
  tx: PostgresTransaction<S>, deps: FreezeProgramConversionDependencies<S>, inputValue: FreezeProgramConversionInput,
): Promise<ProgramConversion> {
  getTransactionIdentity(tx)
  const input = validate.freezeInput(inputValue)
  validate.object(deps, 'dependencies')
  if (!deps.commission || typeof deps.commission.resolve !== 'function') invalid('commission')
  const configured = { source: deps.source, commission: { resolve: deps.commission.resolve.bind(deps.commission) } }
  const [requestHash, visitorHash] = await Promise.all([validate.hash(input), validate.hashText(input.visitorRef)])
  return freezeWithEvidence(tx, configured, { ...input, requestHash, visitorHash, signupGrantId: null }, async scoped => {
    const attribution = input.receiptId === null ? null : await resolveProgramAttribution(scoped, {
      receiptId: input.receiptId, visitorRef: input.visitorRef, programKey: input.policy.programKey, model: input.policy.attributionModel,
    })
    if (attribution && attribution.kind !== input.policy.kind) throw new ProgramConversionError('CONVERSION_CONFLICT')
    const [click] = attribution ? await scoped.select().from(programClick).where(and(eq(programClick.id, attribution.receiptId),
      eq(programClick.linkId, attribution.linkId), eq(programClick.visitorHash, visitorHash))).limit(1) : []
    if (attribution && !click) throw new ProgramConversionError('CONVERSION_INTEGRITY')
    return { proof: attribution && click ? { receiptId: click.id, linkId: attribution.linkId,
      beneficiaryUserId: attribution.beneficiaryUserId, ipHash: click.ipHash, attributedAt: click.createdAt,
      receiptExpiresAt: click.expiresAt } : emptyProof }
  })
}
