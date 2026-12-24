import { describe, expect, it } from 'vitest'
import { ProductWireError, isProductWireError } from './errors.js'

describe('ProductWireError', () => {
  it('is known by its name, also when an app has two copies of this package', () => {
    const e = new ProductWireError('amount is not a valid bigint')
    expect(e.name).toBe('ProductWireError')
    expect(isProductWireError(e)).toBe(true)
    expect(isProductWireError({ name: 'ProductWireError' })).toBe(true)
    expect(isProductWireError(new Error('x'))).toBe(false)
    expect(isProductWireError(null)).toBe(false)
  })
})
