// @vitest-environment jsdom
import { readBlocks, writeBlocks, type Block } from '@openprim/blocks'
import { describe, expect, it } from 'vitest'
import { BlockDocument } from '../document/block-document'
import { saved, testBlocks } from '../test-blocks'
import type { EditorBlock } from '../types'
import { asHtml, HTML, repaired } from './repair'

const { paragraph: p, heading: h } = saved
/** As the real one: the level in the marker has to be that of the tag. */
const strict = (block: EditorBlock): EditorBlock => (block.type.name === 'core/heading'
  ? { ...block, type: { ...block.type, read: (one: Block) => (one.parts.join('').includes(`<h${String(one.attributes.level ?? 2)}>`) ? block.type.read(one) : null) } }
  : block)
const html: EditorBlock = {
  type: { name: HTML, group: 'dynamic', defaults: {}, supports: [], fields: [], read: ({ parts }) => ({ values: { html: parts.join('') }, fields: {}, children: [] }), write: ({ values }) => ({ attributes: {}, parts: [String(values.html)] }) },
  choices: testBlocks()[0]!.choices,
}
/** Only its markup says `label`, as HTML. */
const note: EditorBlock = {
  type: {
    name: 'core/note', group: 'text', defaults: {}, supports: [], fields: [],
    read: ({ attributes, parts }) => (parts.join('').includes('<aside>') ? { values: attributes, fields: {}, children: [] } : null),
    write: ({ values: { label, ...attributes } }) => ({ attributes, parts: [`<aside>${typeof label === 'string' ? label : ''}</aside>`] }),
  },
  choices: testBlocks()[0]!.choices,
}
const texts = new BlockDocument([...testBlocks().map(strict), html, note])
const only = (content: string) => readBlocks(content)[0]!
const repair = (content: string) => {
  const made = repaired(only(content), texts)
  return made && writeBlocks([made])
}

describe('a block that does not fit its settings', () => {
  it('is written new from its settings', () => {
    expect(repair(h('One <b>two</b>').replace('wp:heading', 'wp:heading {"level":3}'))).toBe('<!-- wp:heading {"level":3} -->\n<h3>One <b>two</b></h3>\n<!-- /wp:heading -->')
  })

  it('takes no markup from its marker', () => {
    expect(repair('<!-- wp:note {"size":2,"label":"\\u003cimg src=x onerror=alert(1)\\u003e"} -->\n<p></p>\n<!-- /wp:note -->'))
      .toBe('<!-- wp:note {"size":2} -->\n<aside></aside>\n<!-- /wp:note -->')
  })

  it('stays when words would get lost', () => {
    expect(repair(p('One').replace('</p>', '</p><p>Two</p>'))).toBeNull()
    expect(repair('<!-- wp:acme/map -->\n<p>One</p>\n<!-- /wp:acme/map -->')).toBeNull()
  })

  it('becomes HTML as it is, but not with blocks in it', () => {
    expect(writeBlocks([asHtml(only('<!-- wp:acme/map {"a":1} -->\n<i>One</i>\n<!-- /wp:acme/map -->'), texts)!])).toBe('<!-- wp:html -->\n<i>One</i>\n<!-- /wp:html -->')
    expect(asHtml(only(saved.group(p('One'))), texts)).toBeNull()
    expect(asHtml(only(p('One')), new BlockDocument(testBlocks()))).toBeNull()
  })
})
