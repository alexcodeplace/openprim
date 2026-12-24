import { describe, expect, it } from 'vitest'
import { isOurMark, markPage } from './mark.js'

const pageOf = async (path: string) => (await markPage('secret', path))?.page
const missedOf = async (missedSearch: string) => (await markPage('secret', '/search', { missedSearch }))?.missed

describe('the path of a page', () => {
  it.each([
    ['/', '/'],
    ['/about', '/about'],
    ['/about/', '/about'],
    ['//about///us', '/about/us'],
    ['/about?mail=ada@example.test', '/about'],
    ['/about#team', '/about'],
    ['/caf%C3%A9', '/café'],
    ['/caf%c3%a9', '/café'],
    ['/café', '/café'],
    ['/two%20words', '/two words'],
    // These would be another page if they were decoded.
    ['/a%2fb', '/a%2Fb'],
    ['/who%3f', '/who%3F'],
    ['/no%23one', '/no%23one'],
    ['/100%25', '/100%25'],
    ['/100%2525', '/100%2525'],
    // A browser reads these two as the address of another site.
    ['/%5cexample.test', '/%5Cexample.test'],
    ['/%09/example.test', '/%09/example.test'],
    ['/zero%00', '/zero%00'],
  ])('%s is stored as %s', async (path, page) => {
    expect(await pageOf(path)).toBe(page)
    expect(await pageOf(page)).toBe(page)
  })

  it.each(['', 'about', '?a=1', 'https://example.test/about', '/%', '/%E9', '/\ud800'])('%j is no path', async (path) => {
    expect(await markPage('secret', path)).toBeNull()
  })

  it('has at most 300 characters', async () => {
    expect(await pageOf(`/${'x'.repeat(299)}`)).toHaveLength(300)
    expect(await markPage('secret', `/${'x'.repeat(300)}`)).toBeNull()
    // What counts is the path as it is stored.
    expect(await pageOf(`/${'%C3%A9'.repeat(299)}`)).toHaveLength(300)
  })
})

describe('the words of a search that found nothing', () => {
  it('are kept in one form', async () => {
    expect(await missedOf('  Red \n  SHOES ')).toBe('red shoes')
    expect(await missedOf('size 42 2026')).toBe('size 42 2026')
  })

  it.each([
    'ada@example.test', 'ada＠example.test', '+49 170 1234567', '4111 1111 1111 1111', '٠١٢٣٤٥٦', '１２３４５６７', 'x'.repeat(81), '\ud800', ' ', '',
  ])('are left out when they may be about a person, or are no words: %j', async (search) => {
    const mark = await markPage('secret', '/search', { missedSearch: search })
    expect(mark).toEqual({ page: '/search', key: expect.any(String) })
    expect(await isOurMark('secret', mark!)).toBe(true)
  })
})

describe('the signature', () => {
  it('holds for the mark as it is, and for nothing else', async () => {
    const mark = (await markPage('secret', '/search', { missedSearch: 'red shoes' }))!
    expect(await isOurMark('secret', mark)).toBe(true)
    expect(await isOurMark('another', mark)).toBe(false)
    for (const change of [{ page: '/other' }, { missed: 'blue shoes' }, { missed: undefined }, { missed: '' }, { key: '' }, { key: `${mark.key}x` }]) {
      expect(await isOurMark('secret', { ...mark, ...change })).toBe(false)
    }
  })

  it('is the same for every visitor, so that a page can be cached', async () => {
    expect(await markPage('secret', '/about')).toEqual(await markPage('secret', '/about/'))
  })

  it('is never made without a secret', async () => {
    await expect(markPage('', '/about')).rejects.toThrow(TypeError)
  })
})
