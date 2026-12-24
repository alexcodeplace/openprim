// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { ariaKeys, keysOf } from './key-names'

afterEach(() => { vi.restoreAllMocks() })

it('leaves a key of the browser alone on a Mac, and names the others as there', () => {
  expect(keysOf('redo')).toEqual(['Mod-Shift-z', 'Mod-y'])
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  expect(keysOf('redo')).toEqual(['Mod-Shift-z'])
  expect(ariaKeys('bold')).toBe('Meta+B')
})
