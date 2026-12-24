import { expect, it } from 'vitest'
import { styleOf, withStyle } from './styles'

it.each([
  ['', ''], ['mine', ''], ['mine is-style-dots', 'dots'], ['is-style-default', ''], ['my-is-style-dots', ''],
])('finds the look in "%s"', (className, name) => {
  expect(styleOf({ className })).toBe(name)
})

it('puts a look in the place of another one, and leaves the other classes', () => {
  expect(withStyle({ className: 'mine is-style-dots  big' }, 'wide')).toEqual({ className: 'mine big is-style-wide' })
  expect(withStyle({ className: 'mine is-style-dots' }, '')).toEqual({ className: 'mine' })
  expect(withStyle({ className: 'is-style-dots' }, '')).toEqual({ className: undefined })
  expect(withStyle({}, 'dots')).toEqual({ className: 'is-style-dots' })
})
