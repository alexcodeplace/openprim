import { describe, expect, it } from 'vitest'
import { childPlaces, closeTag, element, onlyElement, openTag, readMarkup, toParts } from './html/index.js'
import { closeBlock, openBlock, readBlocks, writeBlocks, type Block, type BlockType } from './index.js'
import { readSupports, writeSupports } from './supports/index.js'

const heading: BlockType = {
  name: 'core/heading',
  group: 'text',
  defaults: { level: 2 },
  fields: ['content'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'spacing'],
  read(block) {
    const title = onlyElement(readMarkup(block.parts))
    if (!title || title.inner === null || !/^h[1-6]$/.test(title.name)) return null
    return { values: readSupports(this.supports, block.attributes, title), fields: { content: title.inner }, children: [] }
  },
  write({ values, fields }) {
    return {
      attributes: values,
      parts: [element(`h${String(values.level)}`, writeSupports(this.supports, values, { class: 'wp-block-heading' }), fields.content)],
    }
  },
}

const group: BlockType = {
  name: 'core/group',
  group: 'layout',
  defaults: {},
  fields: [],
  supports: ['anchor', 'layout'],
  children: 'any',
  read(block) {
    const box = onlyElement(readMarkup(block.parts))
    return box && { values: readSupports(this.supports, block.attributes, box), fields: {}, children: block.children }
  },
  write({ values, children }) {
    const box = writeSupports(this.supports, values, { class: 'wp-block-group' })
    return { attributes: values, parts: toParts(openTag('div', box), childPlaces(children.length), closeTag('div')) }
  },
}

const read = (content: string): Block => readBlocks(content)[0]!
const marked = (attributes: string, html: string, name = 'heading') => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`

describe('openBlock', () => {
  it('gives the settings and texts', () => {
    const block = read(marked('{"level":3,"later":{"x":1}}', '<h3 class="wp-block-heading" id="top">Hi <em>you</em> &amp; me</h3>'))
    expect(openBlock(heading, block)).toEqual({ values: { level: 3, later: { x: 1 }, anchor: 'top' }, fields: { content: 'Hi <em>you</em> &amp; me' }, children: [] })
  })

  it.each([
    ['white space, order of classes and of attributes', '{"className":"a"}', ' <h2  id="x"\nclass="a  wp-block-heading">x</h2>\n\n'],
    ['the order and spelling of declarations', '{"style":{"color":{"text":"red"},"spacing":{"padding":"1px"}}}', '<h2 style="padding: 1px; color:red;" class="wp-block-heading has-text-color">x</h2>'],
    ['a default that is written down', '{"level":2}', '<h2 class="wp-block-heading">x</h2>'],
  ])('does not mind %s', (_, attributes, html) => {
    expect(openBlock(heading, read(marked(attributes, html)))).not.toBeNull()
  })

  it.each([
    ['another level than the marker says', '{"level":3}', '<h2 class="wp-block-heading">x</h2>'],
    ['another color than the marker says', '{"textColor":"red"}', '<h2 class="wp-block-heading has-blue-color has-text-color">x</h2>'],
    ['an attribute that nothing explains', '', '<h2 class="wp-block-heading" title="x">x</h2>'],
    ['a declaration that nothing explains', '', '<h2 class="wp-block-heading" style="color:red">x</h2>'],
    ['something next to it', '', '<h2 class="wp-block-heading">x</h2><p>y</p>'],
    ['a comment', '', '<h2 class="wp-block-heading">x</h2><!-- y -->'],
    ['a tag without an end', '', '<h2 class="wp-block-heading">x'],
    ['attributes that cannot be read', '{"level":2,}', '<h2 class="wp-block-heading">x</h2>'],
  ])('leaves a block closed with %s', (_, attributes, html) => {
    expect(openBlock(heading, read(marked(attributes, html)))).toBeNull()
  })

  it('opens a block with its anchor in the marker, and closes one where the markup says another', () => {
    const content = marked('{"anchor":"a"}', '<h2 id="a" class="wp-block-heading">x</h2>')
    expect(openBlock(heading, read(content))?.values).toEqual({ anchor: 'a' })
    expect(openBlock(heading, read(content.replace('id="a"', 'id="b"')))).toBeNull()
    expect(openBlock(heading, read(content.replace('id="a" ', '')))).toBeNull()
  })

  it('takes a class that only the markup has for one that somebody typed in', () => {
    expect(openBlock(heading, read(marked('', '<h2 class="mine wp-block-heading">x</h2>')))?.values).toEqual({ className: 'mine' })
    expect(openBlock(heading, read(marked('{"className":"a"}', '<h2 class="wp-block-heading b a">x</h2>')))?.values).toEqual({ className: 'a b' })
    // This type has no classes of its own.
    expect(openBlock(group, read(marked('', '<div class="wp-block-group mine"></div>', 'group')))).toBeNull()
  })

  it('leaves a block of another type closed, and one whose children the type would lose', () => {
    expect(openBlock(group, read(marked('', '<h2 class="wp-block-heading">x</h2>')))).toBeNull()
    const forgets: BlockType = { ...group, read: (block) => ({ values: block.attributes, fields: {}, children: [] }) }
    const block = read(marked('', '<div class="wp-block-group"><!-- wp:more /--></div>', 'group'))
    expect(openBlock(group, block)?.children).toHaveLength(1)
    expect(openBlock(forgets, block)).toBeNull()
  })
})

describe('closeBlock', () => {
  it('writes a new block, without defaults', () => {
    const ordered = closeBlock(heading, { values: { textColor: 'accent-1', level: 3 }, fields: { content: 'New' }, children: [] })
    expect(Object.keys(ordered.attributes)).toEqual(['textColor', 'level'])
    const block = closeBlock(heading, { values: { level: 2, textColor: 'accent-1' }, fields: { content: 'New' }, children: [] })
    expect(writeBlocks([block])).toBe(marked('{"textColor":"accent-1"}', '<h2 class="wp-block-heading has-accent-1-color has-text-color">New</h2>'))
  })

  const odd = '<!--  wp:heading {"zebra":1,"level":2, "className":"b a"} -->\n\n<h2 id=x   class="a b wp-block-heading">Old</h2> <!-- /wp:core/heading -->'

  it('gives back the same text when nothing changed', () => {
    const block = read(odd)
    expect(writeBlocks([closeBlock(heading, openBlock(heading, block)!, block)])).toBe(odd)
  })

  it('changes only the text in the markup when only the text changed', () => {
    const block = read(odd)
    const content = openBlock(heading, block)!
    expect(writeBlocks([closeBlock(heading, { ...content, fields: { content: '<b>N</b> <i>w</i>' } }, block)])).toBe(odd.replace('Old', '<b>N</b> <i>w</i>'))
  })

  it('sees a change that is only white space', () => {
    const block = read(marked('', '<h2 class="wp-block-heading"><b>a</b><i>b</i></h2>'))
    const content = openBlock(heading, block)!
    const changed = closeBlock(heading, { ...content, fields: { content: '<b>a</b> <i>b</i>' } }, block)
    expect(changed.parts).toEqual(['\n<h2 class="wp-block-heading"><b>a</b> <i>b</i></h2>\n'])
  })

  it('writes an anchor into the marker and the markup', () => {
    const block = read(marked('', '<h2 class="wp-block-heading">x</h2>'))
    const changed = closeBlock(heading, { ...openBlock(heading, block)!, values: { anchor: 'a' } }, block)
    expect(writeBlocks([changed])).toBe(marked('{"anchor":"a"}', '<h2 class="wp-block-heading" id="a">x</h2>'))
  })

  it('keeps a class where it was until somebody changes the classes', () => {
    const block = read(marked('', '<h2 class="mine wp-block-heading">x</h2>'))
    const content = openBlock(heading, block)!
    const write = (change: Partial<typeof content>) => writeBlocks([closeBlock(heading, { ...content, ...change }, block)])
    expect(write({ fields: { content: 'y' } })).toBe(marked('', '<h2 class="mine wp-block-heading">y</h2>'))
    expect(write({ values: { ...content.values, textColor: 'red' } })).toBe(marked('{"textColor":"red"}', '<h2 class="wp-block-heading mine has-red-color has-text-color">x</h2>'))
    expect(write({ values: { className: 'mine too' } })).toBe(marked('{"className":"mine too"}', '<h2 class="wp-block-heading mine too">x</h2>'))
    expect(write({ values: {} })).toBe(marked('', '<h2 class="wp-block-heading">x</h2>'))
  })

  it('opens a tag with a named character, and keeps it as it was written', () => {
    const block = read(marked('', '<h2 class="wp-block-heading" id="caf&eacute;">x</h2>'))
    const content = openBlock(heading, block)!
    expect(content.values).toEqual({ anchor: 'café' })
    expect(writeBlocks([closeBlock(heading, { ...content, fields: { content: 'y' } }, block)])).toBe(marked('', '<h2 class="wp-block-heading" id="caf&eacute;">y</h2>'))
  })

  it('leaves out a value that has become the default', () => {
    const block = read(marked('{"level":3}', '<h3 class="wp-block-heading">x</h3>'))
    const changed = closeBlock(heading, { ...openBlock(heading, block)!, values: { level: 2 } }, block)
    expect(writeBlocks([changed])).toBe(marked('', '<h2 class="wp-block-heading">x</h2>'))
  })

  it('keeps attributes in their place', () => {
    const block = read(odd)
    const content = openBlock(heading, block)!
    const changed = closeBlock(heading, { ...content, values: { added: true, ...content.values, className: 'c' } }, block)
    expect(writeBlocks([changed])).toContain('<!-- wp:heading {"zebra":1,"level":2,"className":"c","added":true,"anchor":"x"} -->')
  })

  it('writes the attributes in the order of the type, when it has one', () => {
    const type: BlockType = { ...heading, order: ['level', 'added'] }
    const values = { anchor: 'x', zebra: 1, added: true, textColor: 'a', level: 3 }
    const ordered = ['level', 'added', 'textColor', 'anchor', 'zebra']
    expect(Object.keys(closeBlock(type, { values, fields: { content: 'x' }, children: [] }).attributes)).toEqual(ordered)
    const block = read(marked('{"textColor":"a","level":3}', '<h3 class="wp-block-heading has-a-color has-text-color">x</h3>'))
    expect(Object.keys(closeBlock(type, { ...openBlock(type, block)!, values }, block).attributes)).toEqual(ordered)
  })

  it('keeps the markup around children, and makes room for new ones', () => {
    const block = read(marked('', '<div   class="wp-block-group"><!-- wp:more /--></div>', 'group'))
    const content = openBlock(group, block)!
    const more = content.children[0]!
    expect(writeBlocks([closeBlock(group, { ...content, children: [more, more] }, block)]))
      .toBe(marked('', '<div   class="wp-block-group"><!-- wp:more /-->\n\n<!-- wp:more /--></div>', 'group'))
  })

  it('writes a block of an older version in the way of today, but only after a change', () => {
    const type: BlockType = {
      ...heading,
      readOlder: (block) => ({ values: block.attributes, fields: { content: block.parts.join('').trim() }, children: [] }),
    }
    const block = read(marked('{"zebra":1}', 'Old'))
    const content = openBlock(type, block)!
    expect(content.fields).toEqual({ content: 'Old' })
    expect(closeBlock(type, content, block)).toBe(block)
    expect(writeBlocks([closeBlock(type, { ...content, values: { textColor: 'a', zebra: 1 } }, block)]))
      .toBe(marked('{"zebra":1,"textColor":"a"}', '<h2 class="wp-block-heading has-a-color has-text-color">Old</h2>'))
  })

  it('writes everything again for a block of another type', () => {
    const block = read(marked('', '<h2 class="wp-block-heading">x</h2>'))
    expect(closeBlock(group, { values: {}, fields: {}, children: [] }, block)).toEqual({
      name: 'core/group', attributes: {}, parts: ['\n<div class="wp-block-group"></div>\n'], children: [],
    })
  })
})
