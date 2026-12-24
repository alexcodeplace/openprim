// @vitest-environment jsdom
import { getSchema } from '@tiptap/core'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import { describe, expect, it } from 'vitest'
import { saved, testBlocks } from '../test-blocks'
import { BlockDocument } from './block-document'
import { CLOSED, nodeName } from './names'
import { documentExtensions } from './schema'

const blocks = testBlocks()
const schema = getSchema(documentExtensions(blocks))

function open(content: string) {
  const texts = new BlockDocument(blocks)
  const document = texts.read(content, schema)
  document.check()
  return { texts, document, state: EditorState.create({ doc: document }) }
}

/** The position in the text that starts with these words. */
function at(document: DocumentNode, words: string): number {
  let found = -1
  document.descendants((node, position) => {
    if (found < 0 && node.isText && node.text!.includes(words)) found = position + node.text!.indexOf(words)
  })
  if (found < 0) throw new Error(`Not in the document: ${words}`)
  return found
}

const UNKNOWN = '<!-- wp:acme/map {"zoom":3} -->\n<div  data-x=\'1\'>Map</div>\n<!-- /wp:acme/map -->'
const ODD = '<!--   wp:paragraph   {"a": 1}   -->\n<p class="x" >Odd</p>\n<!-- /wp:paragraph -->'

describe('a text nobody edits', () => {
  it.each([
    ['nothing', ''],
    ['only space', ' \n '],
    ['a paragraph', saved.paragraph('One')],
    ['odd space around and between', `\n\n  ${saved.paragraph('One')}${saved.paragraph('Two')}\n\n\n${saved.paragraph('Three')}\n`],
    ['HTML without blocks', '<p>Loose</p>\n<ul><li>x</li></ul>'],
    ['HTML between blocks', `${saved.paragraph('One')}\n\n<p>loose</p>\n\n${saved.paragraph('Two')}`],
    ['unknown blocks, also in others', `${UNKNOWN}\n\n${saved.group(UNKNOWN, saved.paragraph('In it'))}`],
    ['a block where it may not stand', saved.item('Alone')],
    ['a block that never ends', '<!-- wp:paragraph -->\n<p>One</p>'],
    ['lists in lists', saved.list(saved.item('a', saved.list(saved.item('b'))), saved.item('c'))],
  ])('comes back to the letter: %s', (_, content) => {
    const { texts, document } = open(content)
    expect(texts.write(document)).toBe(content)
  })

  it('has an empty line to write in where there is nothing', () => {
    const { texts, document } = open('')
    expect(document.childCount).toBe(1)
    expect(texts.isEmpty(document)).toBe(true)
  })
})

describe('an edited text', () => {
  it('changes only the block that was edited, and undo brings back every character', () => {
    const content = `\n${ODD}\n\n\n${saved.paragraph('One <b>two</b>')}${UNKNOWN}\n`
    const { texts, state } = open(content)
    const typed = state.tr.insertText('!', at(state.doc, 'One') + 3)
    expect(texts.write(typed.doc)).toBe(content.replace('One', 'One!'))
    const back = typed.delete(at(typed.doc, 'One!') + 3, at(typed.doc, 'One!') + 4)
    expect(texts.write(back.doc)).toBe(content)
  })

  it('leaves the markers and the markup of a block alone when only something in it changes', () => {
    const content = `<!--  wp:group  -->\n<div>${saved.paragraph('One')}   ${saved.paragraph('Two')}</div>\n<!-- /wp:group -->`
    const { texts, state } = open(content)
    expect(texts.write(state.tr.insertText('!', at(state.doc, 'Two') + 3).doc)).toBe(content.replace('Two', 'Two!'))
  })

  it('keeps a field to the letter while another one changes', () => {
    const content = saved.item('a  &copy;', saved.list(saved.item('b')))
    const { texts, state } = open(saved.list(content))
    expect(texts.write(state.tr.insertText('!', at(state.doc, 'b') + 1).doc)).toBe(saved.list(content.replace('b</li>', 'b!</li>')))
  })

  it('gives an empty text back as the one that was read last', () => {
    const { texts } = open('')
    expect(texts.write(texts.read(' \n', schema))).toBe(' \n')
  })

  it('puts an empty line between blocks that did not stand side by side', () => {
    const [one, two, three] = [saved.paragraph('One'), saved.paragraph('Two'), saved.paragraph('Three')]
    const { texts, state } = open(`${one}${two}${three}\n`)
    const middle = state.doc.child(1)
    const from = state.doc.child(0).nodeSize
    expect(texts.write(state.tr.delete(from, from + middle.nodeSize).doc)).toBe(`${one}\n\n${three}\n`)
    const added = texts.create('core/paragraph', { fields: { content: 'New' } }, schema)!
    expect(texts.write(state.tr.insert(from, added).doc)).toBe(`${one}\n\n${saved.paragraph('New')}\n\n${two}${three}\n`)
  })

  it('saves nothing for one empty line, and an empty line between others as a block', () => {
    const { texts, state } = open(saved.paragraph('One'))
    const empty = texts.create('core/paragraph', {}, schema)!
    expect(texts.write(state.tr.replaceWith(0, state.doc.content.size, empty).doc)).toBe('')
    expect(texts.write(state.tr.insert(state.doc.content.size, empty).doc)).toBe(`${saved.paragraph('One')}\n\n${saved.paragraph('')}`)
  })
})

describe('the document', () => {
  it('has a closed frame for what it cannot open, wherever that stands', () => {
    const { document } = open(`${UNKNOWN}\n\n${saved.group(UNKNOWN)}\n\n${saved.item('Alone')}\n\nloose`)
    expect(document.children.map(({ type }) => type.name)).toEqual([CLOSED, nodeName('core/group'), CLOSED, CLOSED])
    expect(document.child(1).firstChild!.firstChild!.type.name).toBe(CLOSED)
  })

  it('opens a text with thousands of blocks in each other', () => {
    const [before, after] = saved.group('|').split('|') as [string, string]
    const content = before.repeat(20_000) + saved.paragraph('One') + after.repeat(20_000)
    const { texts, document } = open(content)
    let [node, depth] = [document.firstChild!, 0]
    for (; node.type.name === nodeName('core/group'); depth += 1) node = node.firstChild!.firstChild!
    expect([node.type.name, depth]).toEqual([CLOSED, 100])
    expect(texts.codeOf(document.children)).toBe(content)
  })

  it('has fields before and behind the children', () => {
    const { document } = open(saved.quote('Alex', saved.paragraph('Said')))
    expect(document.firstChild!.children.map(({ type }) => type.name)).toEqual(['children_core__quote', 'field_core__quote_citation'])
  })

  it('gives the blocks of a content as they were, without the space between them', () => {
    const { texts } = open('')
    const nodes = texts.nodesOf(`${saved.paragraph('One')}\n\n${UNKNOWN}`, schema)
    expect(nodes).toHaveLength(2)
    expect(texts.codeOf(nodes)).toBe(`${saved.paragraph('One')}\n\n${UNKNOWN}`)
  })
})
