import { createSecretBox } from '@openprim/util/crypto'
import type { ConnectInvoiceIssuerInput, InvoiceIssuerKeyring } from './types.js'
import type { IssuerRow } from './rows.js'
import { view } from './rows.js'
import { integrity, InvoiceIssuerError } from './errors.js'
import * as v from './validate.js'

interface Envelope {
  version: 1
  issuerId: string
  ownerRef: string
  provider: string
  keyId: string
  request: ConnectInvoiceIssuerInput
  credentialRef: string
  verifiedAt: string
  createdAt: string
}
export async function seal(row: Omit<IssuerRow, 'credentialEnvelope'>, input: ConnectInvoiceIssuerInput, ring: InvoiceIssuerKeyring): Promise<string> {
  const envelope: Envelope = { version: 1, issuerId: row.id, ownerRef: row.ownerRef, provider: row.provider, keyId: row.keyId,
    request: input, credentialRef: row.credentialRef, verifiedAt: row.verifiedAt.toISOString(), createdAt: row.createdAt.toISOString() }
  return createSecretBox({ current: row.keyId, keys: ring.keys }).seal(v.envelopeText(envelope), ownerOf(row.id))
}
const ownerOf = (issuerId: string) => ({ for: `invoice-issuer:${issuerId}` })
/** Internal only: verifies bound ciphertext before exposing credentials to same-owner issuance code. */
export async function loadVerifiedIssuerRequest(row: IssuerRow, ring: InvoiceIssuerKeyring): Promise<ConnectInvoiceIssuerInput> {
  const publicValue = view(row)
  if (!Object.hasOwn(ring.keys, row.keyId)) throw new InvoiceIssuerError('ISSUER_KEY_UNAVAILABLE')
  try {
    v.id(row.keyId, 'keyId', 64)
    integrity(typeof row.credentialEnvelope === 'string' && row.credentialEnvelope.length >= 40 && row.credentialEnvelope.length <= 90000)
    const text = await createSecretBox({ current: row.keyId, keys: ring.keys }).open(row.credentialEnvelope, ownerOf(row.id))
    integrity(new TextEncoder().encode(text).byteLength <= v.MAX_ENVELOPE_BYTES)
    const envelope: unknown = JSON.parse(text)
    v.object(envelope, 'envelope')
    integrity(envelope.version === 1 && envelope.issuerId === publicValue.id && envelope.ownerRef === publicValue.ownerRef
      && envelope.provider === publicValue.provider && envelope.keyId === row.keyId && envelope.credentialRef === publicValue.credentialRef
      && envelope.verifiedAt === publicValue.verifiedAt.toISOString() && envelope.createdAt === publicValue.createdAt.toISOString())
    const request = v.input(envelope.request as ConnectInvoiceIssuerInput)
    integrity(request.operationId === publicValue.operationId && request.provider === publicValue.provider
      && JSON.stringify(request.currencies) === JSON.stringify(publicValue.currencies)
      && JSON.stringify(request.languages) === JSON.stringify(publicValue.languages))
    return request
  } catch { throw new InvoiceIssuerError('ISSUER_INTEGRITY') }
}
export async function assertOriginalRequest(row: IssuerRow, ring: InvoiceIssuerKeyring, input: ConnectInvoiceIssuerInput): Promise<void> {
  const original = await loadVerifiedIssuerRequest(row, ring)
  if (JSON.stringify(original) !== JSON.stringify(input)) throw new InvoiceIssuerError('ISSUER_CONFLICT')
}
