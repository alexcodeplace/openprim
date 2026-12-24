// @vitest-environment jsdom
import { getSchema } from '@tiptap/core'
import { EditorState, NodeSelection } from '@tiptap/pm/state'
import { describe, expect, it } from 'vitest'
import { BlockDocument } from '../document/block-document'
import { documentExtensions } from '../document/schema'
import { textBlocks } from '../text'
import { openClosed } from './loose'

const blocks = textBlocks()
const schema = getSchema(documentExtensions(blocks))
const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const p = (text: string) => wrap('paragraph', '', `<p>${text}</p>`)
const li = (text: string) => wrap('list-item', '', `<li>${text}</li>`)

/** The text after its first block was opened. `null` when that is not possible. */
function opened(content: string): string | null {
  const texts = new BlockDocument(blocks)
  const { tr } = EditorState.create({ doc: texts.read(content, schema) })
  tr.setSelection(NodeSelection.create(tr.doc, 0))
  if (!openClosed(tr, texts)) return null
  tr.doc.check()
  return texts.write(tr.doc)
}

describe('HTML in no block', () => {
  it.each([
    ['words', 'plain <b>words</b>\nin two lines\n\nmore words', [p('plain <b>words</b><br>in two lines'), p('more words')]],
    ['line breaks with tags', 'a<br>\nb<br><br>c', [p('a<br>b<br><br>c')]],
    ['paragraphs', '<p>a</p>\n<p class="x">b</p>', [p('a'), wrap('paragraph', '{"className":"x"}', '<p class="x">b</p>')]],
    ['an aligned paragraph', '<p style="text-align: center;">a</p>', [wrap('paragraph', '{"style":{"typography":{"textAlign":"center"}}}', '<p class="has-text-align-center">a</p>')]],
    ['a heading', '<h3>a</h3>', [wrap('heading', '{"level":3}', '<h3 class="wp-block-heading">a</h3>')]],
    ['a list', '<ul>\n<li>a</li>\n<li>b</li>\n</ul>', [wrap('list', '', `<ul class="wp-block-list">${li('a')}\n\n${li('b')}</ul>`)]],
    ['a quote', '<blockquote><p>a</p></blockquote>', [wrap('quote', '', `<blockquote class="wp-block-quote">${p('a')}</blockquote>`)]],
    ['code', '<pre>a\n  b</pre>', [wrap('code', '', '<pre class="wp-block-code"><code>a\n  b</code></pre>')]],
    ['details', '<details><summary>s</summary><p>a</p></details>', [wrap('details', '', `<details class="wp-block-details"><summary>s</summary>${p('a')}</details>`)]],
    ['a box around all of it', '<div><p>a</p>b</div>', [p('a'), p('b')]],
    ['what has no block here, between others', 'a<table><tr><td>b</td></tr></table><!-- c --><p>d</p>', [p('a'), '<table><tbody><tr><td>b</td></tr></tbody></table>', '<!-- c -->', p('d')]],
    ['an attribute that a block cannot hold', '<p>a</p><pre data-x="1">b</pre>', [p('a'), '<pre data-x="1">b</pre>']],
  ])('becomes blocks: %s', (_, html, expected) => {
    expect(opened(html)).toBe(expected.join('\n\n'))
  })

  it.each([
    ['no block for it', '<table><tbody><tr><td>b</td></tr></tbody></table>'],
    ['a tag that ends elsewhere', `<div class="a"><p>a</p>\n\n${p('b')}\n\n</div>`],
    ['a marker that leads nowhere', '<p>a</p>\n<!-- /wp:paragraph -->'],
    ['a block that is open already', p('a')],
  ])('stays as it is: %s', (_, content) => {
    expect(opened(content)).toBeNull()
  })
})

describe('a paragraph with blocks in it', () => {
  it.each([
    ['behind the words', wrap('paragraph', '{"className":"x"}', `<p class="x">a</p>${p('b')}`), [wrap('paragraph', '{"className":"x"}', '<p class="x">a</p>'), p('b')]],
    ['between the words', wrap('paragraph', '', `<p>a${p('b')}c</p>`), [p('a'), p('b'), p('c')]],
  ])('comes apart: %s', (_, content, expected) => {
    expect(opened(content)).toBe(expected.join('\n\n'))
  })
})
