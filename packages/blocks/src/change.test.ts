import { describe, expect, it } from 'vitest'
import { changeBlock, readBlocks, writeBlocks, type Block } from './index.js'

const read = (content: string): Block => readBlocks(content)[0]!
const write = (block: Block): string => writeBlocks([block])
const item = (text: string): Block => read(`<!-- wp:item -->${text}<!-- /wp:item -->`)

describe('changeBlock', () => {
  it('keeps the markers when the markup changes', () => {
    const block = read('<!--  wp:core/paragraph {"b":1, "a":2} -->x<!--  /wp:paragraph -->')
    expect(write(changeBlock(block, { parts: ['y'] }))).toBe('<!--  wp:core/paragraph {"b":1, "a":2} -->y<!--  /wp:paragraph -->')
  })

  it('writes the first marker again when the attributes change', () => {
    const block = read('<!--  wp:core/paragraph {"b":1, "a":2} -->x<!--  /wp:paragraph -->')
    expect(write(changeBlock(block, { attributes: { b: 1, a: 3 } }))).toBe('<!-- wp:paragraph {"b":1,"a":3} -->x<!--  /wp:paragraph -->')
    expect(write(changeBlock(block, { attributes: { a: 2, b: 1 } }))).toBe(write(block))
  })

  it('gives an empty block an end when something stands in it', () => {
    expect(write(changeBlock(read('<!-- wp:x {"a":1} /-->'), { parts: ['y'] }))).toBe('<!-- wp:x {"a":1} -->y<!-- /wp:x -->')
    expect(write(changeBlock(read('<!-- wp:x {"a":1} /-->'), { attributes: { a: 2 } }))).toBe('<!-- wp:x {"a":2} /-->')
  })

  it('ends a block that had no end when it is written again', () => {
    expect(write(changeBlock(read('<!-- wp:x -->y'), { attributes: { a: 1 } }))).toBe('<!-- wp:x {"a":1} -->y<!-- /wp:x -->')
  })

  it.each([
    ['takes one out', '<ul><!-- wp:item -->1<!-- /wp:item -->\n\n<!-- wp:item -->2<!-- /wp:item --></ul>', ['a'], ['<ul>', null, '</ul>']],
    ['takes all out', '<ul><!-- wp:item -->1<!-- /wp:item -->\n\n<!-- wp:item -->2<!-- /wp:item --></ul>', [], ['<ul></ul>']],
    ['adds one', '<ul><!-- wp:item -->1<!-- /wp:item --></ul>', ['a', 'b'], ['<ul>', null, '\n\n', null, '</ul>']],
    ['adds the first ones inside the markup', '\n<div><p>x</p><div class="inner"></div></div>\n', ['a', 'b'], ['\n<div><p>x</p><div class="inner">', null, '\n\n', null, '</div></div>\n']],
  ])('%s', (_, inside, texts, parts) => {
    const changed = changeBlock(read(`<!-- wp:list -->${inside}<!-- /wp:list -->`), { children: texts.map(item) })
    expect(changed.parts).toEqual(parts)
    expect(changed.children.map((child) => child.parts[0])).toEqual(texts)
  })
})
