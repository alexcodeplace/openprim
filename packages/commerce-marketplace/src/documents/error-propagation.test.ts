import { describe, expect, it } from 'vitest'
import { PromotionError } from '@openprim/commerce-promotions'
import { safely, isMarketplaceDocumentError } from './errors.js'

describe('native marketplace document error boundary', () => {
  it.each(['PROMOTION_NOT_FOUND', 'PROMOTION_CONFLICT'] as const)('preserves known public promotion outcome %s', async code => {
    const original = new PromotionError(code)
    await expect(safely(async () => { throw original })).rejects.toBe(original)
    await expect(safely(async () => { throw { name: original.name, code: original.code, message: original.code } }))
      .rejects.toMatchObject({ name: 'PromotionError', code: original.code })
  })
  it('still redacts arbitrary SQL/provider exceptions and malformed native error lookalikes', async () => {
    for (const error of [new Error('private source SQL'), { name: 'PromotionError', code: 'PROMOTION_UNKNOWN', message: 'private' }]) {
      await expect(safely(async () => { throw error })).rejects.toSatisfy((value: unknown) => isMarketplaceDocumentError(value)
        && value.code === 'MARKETPLACE_DOCUMENT_INTEGRITY' && !value.message.includes('private'))
    }
  })
})
