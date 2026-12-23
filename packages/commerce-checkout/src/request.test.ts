import { describe, expect, it } from 'vitest'
import { checkoutRequestHash, copyCheckoutInput } from './request.js'
import { CheckoutReplayUnavailableError, CheckoutRequestConflictError, isCheckoutReplayUnavailableError, isCheckoutRequestConflictError, isCheckoutValidationError } from './errors.js'
import { baseCheckoutInput } from './test-fixtures.js'
import type { CheckoutInput } from './types.js'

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
      { ...input, priceMode: 'guessed' },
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
    expect(reason({ ...rest, cartId: 'cart-1' })).toBe('INVALID_INPUT')
    expect(reason({ ...rest, cart: { ...cart, lines: [] } })).toBe('EMPTY_CART')
    expect(reason({ ...rest, cart, cartId: 'cart-1' })).toBe('accepted')
    // @ts-expect-error A cart ID alone was never enough.
    const input: CheckoutInput = { ...rest, cartId: 'cart-1' }
    expect(input).not.toHaveProperty('cart')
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
