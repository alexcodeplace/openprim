import { describe, expect, it } from 'vitest'
import { countResult } from './count-result.js'
import { isFraudContextError } from './errors.js'

describe('fraud count result decoding', () => {
  it.each([[{ cnt: '3' }], [{ cnt: 3 }], [{ cnt: 3n }]])('accepts real direct aggregate rows: %o', row => {
    expect(countResult([row])).toBe(3)
  })
  it('accepts an actual zero', () => {
    expect(countResult([{ cnt: '0' }])).toBe(0)
  })
  it.each([[], {}, { rows: [{ cnt: '3' }] }, [{ cnt: null }], [{ cnt: -1 }], [{ cnt: 0.5 }],
    [{ cnt: NaN }], [{ cnt: Infinity }], [{ cnt: '3junk' }], [{ cnt: '-1' }], [{ cnt: '9007199254740992' }],
    [{ cnt: 9007199254740992n }], [{ cnt: '1' }, { cnt: '2' }]].map(value => ({ value })))('rejects malformed evidence instead of reporting zero: %o', ({ value }) => {
    try { countResult(value as never); throw new Error('Malformed count unexpectedly accepted') }
    catch (error) { expect(isFraudContextError(error)).toBe(true) }
  })
})
