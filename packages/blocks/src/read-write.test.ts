import { describe, expect, it } from 'vitest'
import { readBlocks, writeBlocks, type Block } from './index.js'

const group = '<!-- wp:group {"layout":{"type":"flex"}} -->\n<div class="wp-block-group"><!-- wp:paragraph -->\n<p>One</p>\n<!-- /wp:paragraph -->\n\n<!-- wp:acme/chart {"id":7} /--></div>\n<!-- /wp:group -->'

/** The names as a tree, as in "core/group(core/paragraph)". */
function outline(blocks: readonly Block[]): string {
  return blocks.map(({ name, children }) => `${name ?? 'text'}${children.length > 0 ? `(${outline(children)})` : ''}`).join(' ')
}

describe('readBlocks', () => {
  it('reads names, attributes, markup and children', () => {
    const [block, ...others] = readBlocks(group)
    expect(others).toEqual([])
    expect(block).toMatchObject({
      name: 'core/group',
      attributes: { layout: { type: 'flex' } },
      parts: ['\n<div class="wp-block-group">', null, '\n\n', null, '</div>\n'],
      open: '<!-- wp:group {"layout":{"type":"flex"}} -->',
      close: '<!-- /wp:group -->',
    })
    expect(block!.children[0]).toMatchObject({ name: 'core/paragraph', attributes: {}, parts: ['\n<p>One</p>\n'], children: [] })
    expect(block!.children[1]).toMatchObject({ name: 'acme/chart', attributes: { id: 7 }, parts: [], close: '' })
  })

  it('keeps what stands between the blocks', () => {
    expect(readBlocks('<p>a</p><!-- wp:more /-->\n\n').map(({ name, parts }) => [name, parts])).toEqual([
      [null, ['<p>a</p>']], ['core/more', []], [null, ['\n\n']],
    ])
    expect(readBlocks('')).toEqual([])
  })

  it.each([
    ['the long name', '<!-- wp:core/paragraph -->x<!-- /wp:paragraph -->', 'core/paragraph'],
    ['much white space', '<!-- \n wp:paragraph \t {"a":1} \n -->x<!--  /wp:paragraph  -->', 'core/paragraph'],
    ['attributes that are no JSON', '<!-- wp:paragraph {"a":1,} -->x<!-- /wp:paragraph -->', 'core/paragraph'],
    ['raw signs in the attributes', '<!-- wp:paragraph {"a":"<b> & -- }"} -->x<!-- /wp:paragraph -->', 'core/paragraph'],
    ['attributes at the end', '<!-- wp:paragraph -->x<!-- /wp:paragraph {"a":1} --> y', 'core/paragraph text'],
    ['no end', '<!-- wp:group -->a<!-- wp:paragraph -->b', 'core/group(core/paragraph)'],
    ['no end in the middle', '<!-- wp:group -->a<!-- wp:paragraph -->b<!-- /wp:group --> c', 'core/group(core/paragraph) text'],
    ['an end with another name', '<!-- wp:group --><!-- wp:paragraph -->b<!-- /wp:heading --> c<!-- /wp:group -->', 'core/group(core/paragraph)'],
    ['an end with nothing open', 'a<!-- /wp:group --><!-- wp:more /-->', 'text core/more'],
  ])('accepts %s', (_, content, expected) => {
    expect(outline(readBlocks(content))).toBe(expected)
    expect(writeBlocks(readBlocks(content))).toBe(content)
  })

  it.each([
    '<!--wp:paragraph-->',
    '<!-- wp:paragraph {"a":1}-->',
    '<!-- wp:latest-posts/-->',
    '<!-- wp:paragraph{"a":1} -->',
    '<!-- wp:Paragraph -->',
    '<!-- wp:paragraph [1,2] -->',
    '<!-- wp:paragraph',
    '<!-- wp:paragraph {"a":"--><img src=x>"} -->',
    '<!-- wp:paragraph {"a":"--!><img src=x>"} -->',
  ])('takes %s for text', (content) => {
    expect(outline(readBlocks(content))).toBe('text')
    expect(writeBlocks(readBlocks(content))).toBe(content)
  })

  it('takes attributes as data, whatever their names are', () => {
    const [block] = readBlocks('<!-- wp:x {"__proto__":{"evil":true},"constructor":1} /-->')
    expect(Object.keys(block!.attributes)).toEqual(['__proto__', 'constructor'])
    expect((block!.attributes as { evil?: unknown }).evil).toBeUndefined()
  })
})

describe('writeBlocks', () => {
  it('gives back every text, broken ones, too', () => {
    const pieces = [
      '<!-- wp:group -->', '<!-- /wp:group -->', '<!-- wp:group {"a":{"b":[1,"--"]}} -->', '<!-- wp:paragraph -->', '<!-- /wp:paragraph -->',
      '<!--  wp:core/paragraph {} -->', '<!-- /wp:heading -->', '<!-- wp:acme/x /-->', '<!-- wp:x {bad} /-->', '<!-- wp:', '<!--', '-->', '--!>', '{"', '"}', ' /',
      '<p>', '</p>', '\n\n', ' ', 'text', '\u0000', '\ud83d', 'שלום', '<!-- /wp:x {"a":1} -->',
    ]
    let seed = 20261224
    const random = (below: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
      return (seed >>> 8) % below
    }
    for (let round = 0; round < 5000; round++) {
      const content = Array.from({ length: random(24) }, () => pieces[random(pieces.length)]!).join('')
      expect(writeBlocks(readBlocks(content))).toBe(content)
    }
  })

  it('writes a new block with its markers', () => {
    const paragraph: Block = { name: 'core/paragraph', attributes: {}, parts: ['\n<p>One</p>\n'], children: [] }
    expect(writeBlocks([paragraph])).toBe('<!-- wp:paragraph -->\n<p>One</p>\n<!-- /wp:paragraph -->')
    expect(writeBlocks([{ name: 'acme/x', attributes: { a: 1 }, parts: [], children: [] }])).toBe('<!-- wp:acme/x {"a":1} /-->')
  })

  it.each([
    ['say "hi"', 'say \\u0022hi\\u0022'],
    ['a<b>c & d', 'a\\u003cb\\u003ec \\u0026 d'],
    ['a---b', 'a\\u002d\\u002d-b'],
    ['-->', '\\u002d\\u002d\\u003e'],
    ['a\\b', 'a\\u005cb'],
    ['ends with \\', 'ends with \\u005c'],
    ['\\"', '\\u005c\\u0022'],
    ["a-b it's / שלום\n", "a-b it's / שלום\\n"],
  ])('escapes %j as WordPress does', (value, written) => {
    const content = writeBlocks([{ name: 'core/x', attributes: { value }, parts: [], children: [] }])
    expect(content).toBe(`<!-- wp:x {"value":"${written}"} /-->`)
    expect(readBlocks(content)[0]!.attributes).toEqual({ value })
  })

  it('ends a block that had no end when something comes after it', () => {
    const [unclosed] = readBlocks('<!-- wp:group -->a<!-- wp:group -->b')
    const content = writeBlocks([unclosed!, ...readBlocks('<!-- wp:more /-->')])
    expect(outline(readBlocks(content))).toBe('core/group(core/group) core/more')
  })

  it('corrects an end with another name where it would end the wrong block', () => {
    const [odd] = readBlocks('<!-- wp:paragraph -->a<!-- /wp:group -->')
    const content = writeBlocks([{ name: 'core/group', attributes: {}, parts: ['<div>', null, '</div>'], children: [odd!] }])
    expect(content).toBe('<!-- wp:group --><div><!-- wp:paragraph -->a<!-- /wp:paragraph --></div><!-- /wp:group -->')
  })

  it('loses no child that has no place', () => {
    const more: Block = { name: 'core/more', attributes: {}, parts: [], children: [] }
    expect(writeBlocks([{ name: 'core/group', attributes: {}, parts: ['a'], children: [more] }])).toBe('<!-- wp:group -->a<!-- wp:more /--><!-- /wp:group -->')
  })
})

describe('with a text that wants to keep the server busy', () => {
  const many = 100_000
  it.each([
    ['beginnings', '<!-- wp:group -->'.repeat(many)],
    ['ends', '<!-- /wp:group -->'.repeat(many)],
    ['ends that do not fit', '<!-- wp:group -->'.repeat(many) + '<!-- /wp:x -->'.repeat(many * 2)],
    ['comments without an end', '<!-- '.repeat(many)],
    ['markers without an end', '<!-- wp:x {'.repeat(many)],
    ['markers that share one end', `${'<!-- wp:x { '.repeat(many)}${' '.repeat(many)}-->`],
    ['beginnings that no marker fits, with one end', `${'<!-- wp:x y'.repeat(many)}${' '.repeat(many)}-->`],
    ['blocks side by side', '<!-- wp:more /-->'.repeat(many)],
    ['a long name', `<!-- wp:${'a'.repeat(many * 20)} -->`],
    ['much white space', `<!--${' '.repeat(many * 20)}wp:x -->`],
    ['a long attribute', `<!-- wp:x {"a":"${'\\"}'.repeat(many * 10)}"} /-->`],
    ['deep attributes', `<!-- wp:x {"a":${'['.repeat(many)}${']'.repeat(many)}} /-->`],
  ])('reads and writes %s', (_, content) => {
    // Not toBe, which would print megabytes.
    expect(writeBlocks(readBlocks(content)) === content).toBe(true)
  })
})
