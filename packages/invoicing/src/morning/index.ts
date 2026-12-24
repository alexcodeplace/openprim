import type { InvoiceProvider } from '../port.js'
import { validatePaymentEvidence } from '../payment-evidence.js'
import type { DocumentSpec, InvoiceDocumentResult } from '../types.js'
import {
  morningClient,
  validateMorningDocumentSpec,
  type MorningClient,
} from './client.js'
import {
  validateMorningCredentials,
  type MorningClientOptions,
} from './types.js'

/** Invoices through Morning. */
export function morning(options: MorningClientOptions = {}): MorningProvider {
  return new MorningProvider(options)
}

export type { MorningProvider }

class MorningProvider implements InvoiceProvider {
  readonly kind = 'morning'
  readonly client: MorningClient

  constructor(options: MorningClientOptions = {}) {
    this.client = morningClient(options)
  }

  async validateCredentials(
    credential: unknown,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const result = validateMorningCredentials(credential)
    if (!result.ok) {
      return { ok: false, reason: result.error.message }
    }

    return { ok: true }
  }

  async issue(credential: unknown, spec: DocumentSpec): Promise<InvoiceDocumentResult> {
    const paymentError = validatePaymentEvidence(spec)
    if (paymentError !== null) {
      throw paymentError
    }

    const result = validateMorningCredentials(credential)
    if (!result.ok) {
      throw result.error
    }

    validateMorningDocumentSpec(spec)
    const accessToken = await this.client.exchangeToken(result.credentials)
    return this.client.createDocument(accessToken, spec)
  }
}

export { morningClient } from './client.js'
export {
  invalidMorningCredentialsError,
  isMorningCredentials,
  validateMorningCredentials,
} from './types.js'
export type { MorningClient } from './client.js'
export type {
  MorningClientOptions,
  MorningCredentials,
  MorningDocumentResponse,
  MorningTokenResponse,
} from './types.js'

export { morningVerifier } from './issuer-verifier.js'
