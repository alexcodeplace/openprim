import { describe, expect, it } from 'vitest'
import {
  OrderWireError,
  isOrderWireError,
  isOrderNotFoundError,
  isOrderValidationError,
} from './errors.js'
import { OrderNotFoundError } from '@openprim/commerce-orders'

describe('errors + structural guards (no instanceof)', () => {
  it('isOrderWireError matches by name', () => {
    const e = new OrderWireError('bad amount')
    expect(isOrderWireError(e)).toBe(true)
    expect(isOrderWireError({ name: 'OrderWireError' })).toBe(true)
    expect(isOrderWireError(new Error('x'))).toBe(false)
    expect(isOrderWireError(null)).toBe(false)
  })

  it('re-exports core guards', () => {
    expect(isOrderNotFoundError(new OrderNotFoundError('id'))).toBe(true)
    expect(typeof isOrderValidationError).toBe('function')
  })
})
