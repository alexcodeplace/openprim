import { describe, expect, it } from 'vitest'
import * as astryx from './index'
import type { ISODateString } from './index'

const date: ISODateString = '2026-09-19'

describe('@openprim/ui-astryx', () => {
  it('passes on the parts and types of Astryx under their own names', () => {
    for (const name of ['Button', 'TextInput', 'Selector', 'Card', 'Table'] as const) expect(astryx[name]).toBeDefined()
    expect(astryx.pixel).toBeTypeOf('function')
    expect(date).toBe('2026-09-19')
  })

  it('has the fallback for older browsers', () => {
    expect(astryx.installAnchorPositioningFallback).toBeTypeOf('function')
  })
})
