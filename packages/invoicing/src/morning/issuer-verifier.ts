import { morningClient } from './client.js'
import { validateMorningCredentials, type MorningClientOptions } from './types.js'
import type { InvoiceIssuerVerifier } from '../issuers/types.js'
import { InvoiceIssuerError } from '../issuers/errors.js'
import { credentials as copyCredentials } from '../issuers/validate.js'

/** Verify read-only credential access through the existing token exchange; never issue a test document. */
export function morningVerifier(options: MorningClientOptions = {}): InvoiceIssuerVerifier {
  const client = morningClient({ ...options })
  return { provider: 'morning', async verify(value) {
    const copied = copyCredentials(value)
    const valid = validateMorningCredentials(copied)
    if (!valid.ok) throw new InvoiceIssuerError('ISSUER_INVALID_INPUT', 'credentials')
    try {
      await client.exchangeToken(valid.credentials)
      const { sha256 } = await import('@openprim/util/crypto')
      return { credentialRef: `morning:${await sha256(valid.credentials.apiUser)}` }
    } catch { throw new InvoiceIssuerError('ISSUER_VERIFICATION_FAILED') }
  } }
}
