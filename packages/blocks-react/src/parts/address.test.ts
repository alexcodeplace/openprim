import { expect, it } from 'vitest'
import { readAddress } from './address'

it.each([
  ['example.com/page?a=1', 'https://example.com/page?a=1'],
  [' https://example.com ', 'https://example.com'],
  ['/about', '/about'],
  ['#part', '#part'],
  ['me@example.com', 'mailto:me@example.com'],
  ['tel:+123', 'tel:+123'],
  ['two words', null],
  ['word', null],
  ['javascript:alert(1)', null],
  ['', null],
])('reads %s', (typed, address) => {
  expect(readAddress(typed)).toBe(address)
})
