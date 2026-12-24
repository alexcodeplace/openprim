import type { TransactionalDatabase } from '@openprim/db'
import { invoiceIssuerConnection, type InvoiceIssuersSchema } from './schema.js'
import type { ConnectInvoiceIssuerInput, InvoiceIssuer, InvoiceIssuerKeyring, InvoiceIssuerScope, InvoiceIssuerVerifier } from './types.js'
import { byOperation, databaseNow, view, type IssuerRow } from './rows.js'
import { assertOriginalRequest, seal } from './envelope.js'
import { integrity, InvoiceIssuerError, safely } from './errors.js'
import * as v from './validate.js'

/** Verification is read-only at the provider and occurs before any write transaction. */
export async function connectInvoiceIssuer<S extends InvoiceIssuersSchema>(db: TransactionalDatabase<S>, scopeValue: InvoiceIssuerScope,
  ringValue: InvoiceIssuerKeyring, verifier: InvoiceIssuerVerifier, inputValue: ConnectInvoiceIssuerInput): Promise<InvoiceIssuer> {
  const scope = v.scope(scopeValue), ring = v.keyring(ringValue), input = v.input(inputValue)
  if (!verifier || typeof verifier !== 'object' || Array.isArray(verifier)) throw new InvoiceIssuerError('ISSUER_INVALID_INPUT', 'verifier')
  if (v.provider(verifier.provider) !== input.provider || typeof verifier.verify !== 'function') throw new InvoiceIssuerError('ISSUER_INVALID_INPUT', 'verifier')
  const verify = verifier.verify.bind(verifier)
  return safely(async () => {
    const existing = await byOperation(db, scope, input.operationId)
    if (existing) { await assertOriginalRequest(existing, ring, input); return view(existing) }
    let credentialRef: string
    try {
      const result = await verify({ ...input.credentials })
      v.object(result, 'verification')
      credentialRef = v.text(result.credentialRef, 'credentialRef')
    } catch { throw new InvoiceIssuerError('ISSUER_VERIFICATION_FAILED') }
    const now = await databaseNow(db)
    const identity: Omit<IssuerRow, 'credentialEnvelope'> = { id: crypto.randomUUID(), ownerRef: scope.ownerRef,
      operationId: input.operationId, provider: input.provider, credentialRef, keyId: ring.activeKeyId,
      currencies: [...input.currencies], languages: [...input.languages], active: true, verifiedAt: now, createdAt: now }
    const credentialEnvelope = await seal(identity, input, ring)
    return db.transaction(async tx => {
      const [saved] = await tx.insert(invoiceIssuerConnection).values({ ...identity, credentialEnvelope })
        .onConflictDoNothing({ target: [invoiceIssuerConnection.ownerRef, invoiceIssuerConnection.operationId] }).returning()
      if (saved) {
        integrity(saved.id === identity.id && saved.credentialEnvelope === credentialEnvelope && saved.keyId === identity.keyId && saved.active)
        await assertOriginalRequest(saved, ring, input)
        return view(saved)
      }
      const winner = await byOperation(tx, scope, input.operationId)
      integrity(winner !== null)
      await assertOriginalRequest(winner, ring, input)
      return view(winner)
    })
  })
}
