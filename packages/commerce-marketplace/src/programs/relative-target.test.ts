import { describe, expect, it } from 'vitest'
import { target } from './validate.js'
import { isProgramError } from './errors.js'

describe('program target navigation conformance', () => {
  it('preserves native target normalization and rejects malformed Unicode before replacement', () => {
    expect(target('/shop/../checkout?gift=original#use')).toBe('/checkout?gift=original#use')
    expect(target('/products/café')).toBe('/products/caf%C3%A9')
    for (const path of ['/\ud800', '/%2f%2fhost', '/%255c/host', '//host', '/a/..//host', '/%zz']) {
      let error: unknown
      try { target(path) } catch (caught) { error = caught }
      expect(isProgramError(error)).toBe(true)
      expect(error).toMatchObject({ code: 'PROGRAM_INVALID_INPUT', field: 'targetPath' })
    }
  })
})
