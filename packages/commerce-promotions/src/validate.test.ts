import { describe, expect, it } from 'vitest'
import { isPromoValidationError } from './errors.js'
import type { DiscountLine, Promo, PromoBuyer, PromoUsage } from './types.js'
import { validatePromo } from './validate.js'

const now = new Date('2026-06-20T12:00:00.000Z')
const later = new Date('2026-06-21T00:00:00.000Z')
const save10: Promo = {
  id: 'promo-1', code: 'SAVE10', kind: 'percentage', percent: 10, scope: { kind: 'all' }, eligibility: {}, funder: 'platform', active: true, vendorId: null,
}
const item = (over: Partial<DiscountLine> = {}): DiscountLine => ({ lineId: 'line-a', unitPrice: 10_000n, qty: 1, vendorId: null, ...over })
const check = (promo: Partial<Promo> = {}, buyer: Partial<PromoBuyer & PromoUsage> = {}, line = item()) =>
  validatePromo({ ...save10, ...promo }, { currency: 'USD', lines: [line] }, { userId: 'ada', now, ...buyer })

describe('validatePromo', () => {
  it.each<[string, Partial<Promo>, Partial<PromoBuyer & PromoUsage>]>([
    ['inactive', { active: false }, {}],
    ['not_started', { startsAt: later }, {}],
    ['expired', { endsAt: now }, {}],
    ['currency_mismatch', { currency: 'EUR' }, {}],
    ['min_order_not_met', { currency: 'USD', minOrderAmount: 10_001n }, {}],
    ['max_order_exceeded', { currency: 'USD', maxOrderAmount: 9_999n }, {}],
    ['out_of_scope', { scope: { kind: 'products', ids: ['mug'] } }, {}],
    ['authentication_required', { eligibility: { firstPurchaseOnly: true } }, { userId: null, isFirstPurchase: true }],
    ['authentication_required', { perUserCap: 1 }, { userId: null }],
    ['not_first_purchase', { eligibility: { firstPurchaseOnly: true } }, {}],
    ['not_member', { eligibility: { membersOnly: true } }, {}],
    ['not_on_allowlist', { eligibility: { allowlistOnly: true } }, {}],
    ['quota_exhausted', { maxUses: 5 }, { uses: 5 }],
    ['per_user_cap_reached', { perUserCap: 2 }, { usesByBuyer: 2 }],
  ])('says %s', (reason, promo, buyer) => {
    expect(check(promo, buyer)).toEqual({ ok: false, reason })
  })

  it.each<[string, Partial<Promo>, Partial<PromoBuyer & PromoUsage>, DiscountLine?]>([
    ['without conditions', {}, {}],
    ['at both ends of the order amount', { currency: 'USD', minOrderAmount: 10_000n, maxOrderAmount: 10_001n }, {}],
    ['for a guest', {}, { userId: null }],
    ['until its end', { startsAt: now, endsAt: later }, {}],
    ['for its products', { scope: { kind: 'products', ids: ['mug'] } }, {}, item({ productId: 'mug' })],
    ['for its category', { scope: { kind: 'categories', ids: ['cups'] } }, {}, item({ categoryIds: ['cups'] })],
    ['for its vendor', { scope: { kind: 'vendor', vendorId: 'vendor-1' } }, {}, item({ vendorId: 'vendor-1' })],
    ['with everything it asks for', { eligibility: { firstPurchaseOnly: true, membersOnly: true, allowlistOnly: true }, maxUses: 2, perUserCap: 1 },
      { isFirstPurchase: true, isMember: true, isAllowlisted: true, uses: 1, usesByBuyer: 0 }],
  ])('takes a promotion %s', (_name, promo, buyer, line) => {
    expect(check(promo, buyer, line)).toMatchObject({ ok: true })
  })

  it.each<[string, Partial<Promo>]>([['uses', { maxUses: 5 }], ['usesByBuyer', { perUserCap: 1 }]])('throws when nobody counted: %s', (field, promo) => {
    expect(() => check(promo)).toThrow(expect.objectContaining({ code: 'PROMO_VALIDATION', field }))
  })

  it.each<[string, Partial<Promo>]>([
    ['percent', { percent: undefined }], ['percent', { percent: 120 }], ['percent', { percent: '8.875' }], ['valueAmount', { valueAmount: 5n, currency: 'USD' }],
    ['currency', { minOrderAmount: 1n }], ['currency', { maxOrderAmount: 9_000n }], ['maxOrderAmount', { currency: 'USD', maxOrderAmount: 0n }],
    ['maxOrderAmount', { currency: 'USD', minOrderAmount: 5_000n, maxOrderAmount: 5_000n }], ['maxDiscountAmount', { currency: 'USD', maxDiscountAmount: 0n }],
    ['currency', { kind: 'fixed', percent: undefined, valueAmount: 500n }], ['valueAmount', { kind: 'fixed', percent: undefined }],
    ['bogo', { kind: 'bogo', percent: undefined }], ['bogo.buyQty', { kind: 'bogo', percent: undefined, bogo: { buyQty: 0, getQty: 1 } }],
  ])('throws for a promotion that makes no sense: %s', (field, promo) => {
    let error: unknown
    try { check(promo) } catch (reason) { error = reason }
    expect(isPromoValidationError(error) && error.field).toBe(field)
  })
})
