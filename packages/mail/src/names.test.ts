import { describe, expect, it } from 'vitest'
import { encoded, quoted } from './names.js'

const L = '<ada@example.com>'
/** What a mail program shows for a name in encoded words (RFC 2047). */
const shown = (name: string) => new TextDecoder().decode(Uint8Array.from(
  name.split(' ').map((word) => atob(/^=\?UTF-8\?B\?([\w+/=]+)\?=$/.exec(word)![1]!)).join(''), (byte) => byte.charCodeAt(0)))

describe('a name in quotes', () => {
  it.each([
    ['Lovelace, Ada', '"Lovelace, Ada"'],
    ['Acme Inc.', '"Acme Inc."'],
    ['Ada (Sales)', '"Ada (Sales)"'],
    ['Team: Ada; Bob', '"Team: Ada; Bob"'],
    ['A > B', '"A > B"'],
    ['Ada "Countess" Lovelace', '"Ada \\"Countess\\" Lovelace"'],
    ['Ada 6" Lovelace', '"Ada 6\\" Lovelace"'],
    ['Ada \\ Bob', '"Ada \\\\ Bob"'],
    ['לאבלייס, עדה', '"לאבלייס, עדה"'],
    ['other@example.com, Ada', '"other@example.com, Ada"'],
  ])('has its punctuation: %s', (name, written) => {
    expect(quoted(`${name} ${L}`)).toBe(`${written} ${L}`)
  })

  it('stays the same when the app has put it in quotes', () => {
    for (const name of ['"Lovelace, Ada"', '"Ada \\"Countess\\" Lovelace"', '"Ada"']) expect(quoted(`${name} ${L}`)).toBe(`${name} ${L}`)
  })

  it.each(['ada@example.com', L, `Ada ${L}`, `  Ada  ${L} `, "Conan O'Brien <o'brien@example.com>", `Smith & Sons ${L}`, `עדה לאבלייס ${L}`, `=?UTF-8?B?16LXk9eU?= ${L}`])(
    'is not needed: %s', (raw) => { expect(quoted(raw)).toBe(raw) })
})

describe('an encoded name', () => {
  it.each(['עדה לאבלייס', 'לאבלייס, עדה', '李小龙', 'Ada 🚀', 'Zoë "Z" \\ (Sales)', 'עדה '.repeat(40).trim(), '🚀'.repeat(50)])('reads as it was: %s', (name) => {
    const [, written] = /^(.*) <ada@example\.com>$/.exec(encoded(`${name} ${L}`))!
    expect(written).toMatch(/^[ -~]+$/)
    for (const word of written!.split(' ')) expect(word.length).toBeLessThanOrEqual(75)
    // Each word on its own has to be whole characters.
    for (const word of written!.split(' ')) expect(shown(word)).not.toContain('\uFFFD')
    expect(shown(written!)).toBe(name)
  })

  it('has no quotes left from the app', () => {
    expect(encoded(`"לאבלייס, עדה" ${L}`)).toBe(encoded(`לאבלייס, עדה ${L}`))
  })

  it.each(['ada@example.com', `Ada ${L}`, `"Lovelace, Ada" ${L}`, `Acme, Inc. ${L}`, `=?UTF-8?B?16LXk9eU?= ${L}`])('is not needed: %s', (raw) => {
    expect(encoded(raw)).toBe(raw)
  })
})
