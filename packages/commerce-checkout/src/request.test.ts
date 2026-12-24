import { describe, expect, it } from 'vitest'
import { checkoutRequestHash, copyCheckoutInput } from './request.js'
import { CheckoutReplayUnavailableError, CheckoutRequestConflictError, isCheckoutReplayUnavailableError, isCheckoutRequestConflictError, isCheckoutValidationError } from './errors.js'
import { baseCheckoutInput } from './test-fixtures.js'

describe('checkout request identity', () => {
  it('copies economic fields, canonicalizes UUID case and discards untrusted display/attribution fields', async () => {
    const input = baseCheckoutInput()
    input.buyerRef.userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    input.cart.lines[0]!.variantId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const first = copyCheckoutInput(input)
    input.buyerRef.userId = input.buyerRef.userId.toUpperCase()
    input.cart.lines[0]!.variantId = input.cart.lines[0]!.variantId.toUpperCase()
    input.cart.id = 'another-cart'
    input.cart.lines[0]!.lineId = 'another-line'
    input.cart.subtotal = 1n
    const next = copyCheckoutInput(input)
    expect(next).toEqual(first)
    expect(await checkoutRequestHash(next)).toBe(await checkoutRequestHash(first))
    expect(await checkoutRequestHash(next)).toMatch(/^[a-f0-9]{64}$/)
    input.cart.lines[0]!.qty = 4
    expect(first.cart.lines[0]!.qty).toBe(1)
  })

  it('has the digest that is saved with requests from before, so that a repeated one finds its order', async () => {
    const input = baseCheckoutInput()
    input.buyerRef.userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    input.cart.lines[0]!.variantId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    expect(await checkoutRequestHash(copyCheckoutInput(input))).toBe('f5fe14799edf27a2681b620e32c796a1f5a34268a51734992cfb4f004f6e232c')
  })

  it('has another digest for another code or way of shipping, whatever order the fields come in', async () => {
    const hash = (more: object) => checkoutRequestHash(copyCheckoutInput({ ...baseCheckoutInput('same'), ...more }))
    const plain = await hash({})
    expect(await Promise.all([{ promoCode: ' ' }, { delivery: {} }, { total: 1190n }, { isMember: true }].map(hash))).toEqual([plain, plain, plain, plain])
    const chosen = await hash({ promoCode: 'SAVE10', delivery: { service: 'post', zip: '10115' } })
    expect(await hash({ promoCode: ' SAVE10 ', delivery: { zip: '10115', service: 'post' } })).toBe(chosen)
    expect(new Set([plain, chosen, await hash({ promoCode: 'SAVE10' }), await hash({ promoCode: 'SAVE10', delivery: { service: 'express', zip: '10115' } })]).size).toBe(4)
  })

  it('takes from the cart whether its prices include tax', () => {
    const input = baseCheckoutInput()
    const [line] = input.cart.lines
    const inclusive = { ...input, cart: { ...input.cart, lines: [{ ...line!, price: { ...line!.price, priceMode: 'inclusive' as const } }] } }
    expect([copyCheckoutInput(input).priceMode, copyCheckoutInput(inclusive).priceMode]).toEqual(['exclusive', 'inclusive'])
  })

  it('different economic inputs change the digest', async () => {
    const first = copyCheckoutInput(baseCheckoutInput())
    const changed = { ...first, buyerCountry: 'FR' }
    expect(await checkoutRequestHash(first)).not.toBe(await checkoutRequestHash(changed))
  })

  it('rejects invalid, sparse, duplicated and oversized input before async work', () => {
    const input = baseCheckoutInput()
    const invalid = [
      null,
      { ...input, buyerRef: {} },
      { ...input, currency: 'usd' },
      { ...input, buyerCountry: '' },
      { ...input, cart: { ...input.cart, lines: [{ ...input.cart.lines[0], price: { amount: 1n, currency: 'USD', priceMode: 'guessed' } }] } },
      { ...input, cart: { ...input.cart, lines: [input.cart.lines[0], { ...input.cart.lines[0], variantId: crypto.randomUUID(), price: { amount: 1n, currency: 'USD', priceMode: 'inclusive' } }] } },
      { ...input, cart: { ...input.cart, lines: new Array(1) } },
      { ...input, cart: { ...input.cart, lines: [input.cart.lines[0], input.cart.lines[0]] } },
      { ...input, cart: { ...input.cart, lines: new Array(257) } },
      { ...input, cart: { ...input.cart, lines: [{ ...input.cart.lines[0], price: { amount: -1n, currency: 'USD', priceMode: 'exclusive' } }] } },
    ]
    for (const value of invalid) {
      try { copyCheckoutInput(value as never); throw new Error('expected validation failure') }
      catch (error) { expect(isCheckoutValidationError(error)).toBe(true) }
    }
  })

  it('needs the cart itself, and does not call a cart empty that it was not given', () => {
    const { cart, ...rest } = baseCheckoutInput()
    const reason = (input: unknown) => { try { copyCheckoutInput(input as never); return 'accepted' } catch (error) { return (error as { reason?: string }).reason } }
    expect(reason(rest)).toBe('INVALID_INPUT')
    expect(reason({ ...rest, cart: { ...cart, lines: [] } })).toBe('EMPTY_CART')
    expect(reason({ ...rest, cart })).toBe('accepted')
  })

  it('exposes structural error guards without sensitive conflict context', () => {
    const conflict = new CheckoutRequestConflictError()
    expect(isCheckoutRequestConflictError(conflict)).toBe(true)
    expect(isCheckoutRequestConflictError({ name: conflict.name, code: conflict.code })).toBe(true)
    expect(isCheckoutRequestConflictError(new Error('wrong'))).toBe(false)
    expect(conflict).not.toHaveProperty('orderId')
    const recovery = new CheckoutReplayUnavailableError('owned-order')
    expect(isCheckoutReplayUnavailableError(recovery)).toBe(true)
    expect(isCheckoutReplayUnavailableError({ name: recovery.name, code: recovery.code, orderId: 'owned-order' })).toBe(true)
    expect(isCheckoutReplayUnavailableError({ name: recovery.name, code: recovery.code })).toBe(false)
    expect(isCheckoutReplayUnavailableError(conflict)).toBe(false)
  })
})
