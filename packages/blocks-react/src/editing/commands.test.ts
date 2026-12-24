// @vitest-environment jsdom
import { getSchema } from '@tiptap/core'
import { EditorState, NodeSelection, TextSelection, type Transaction } from '@tiptap/pm/state'
import { describe, expect, it } from 'vitest'
import { BlockDocument } from '../document/block-document'
import { nodeName } from '../document/names'
import { documentExtensions } from '../document/schema'
import { saved, testBlocks } from '../test-blocks'
import { textBlocks } from '../text'
import type { EditorBlock } from '../types'
import { dropBeside } from './beside'
import { BlockSelection, chosenBlocks } from './block-selection'
import { dropBlocks, pasteBlocks } from './clipboard'
import { addLine, changeLines, changeValues, clearBlocks, freshBlock, groupBlocks, insertBlocks, moveBlocks, removeBlocks, repeatBlocks, takes, turnChoices, turnInto, ungroupBlock } from './commands'
import { eraseAcross, joinAfter, joinBefore, splitLine } from './writing'

const { paragraph: p, heading: h, group, list, item, quote, code } = saved
const blocks = testBlocks()
const schema = getSchema(documentExtensions(blocks))
const all = (...content: string[]) => content.join('\n\n')

/** A text with the cursor at `|`, or with everything from `[` to `]` selected. */
function open(marked: string, own?: readonly EditorBlock[]) {
  const texts = new BlockDocument(own ?? blocks)
  const doc = texts.read(marked, own ? getSchema(documentExtensions(own)) : schema)
  const spots: Record<string, number> = {}
  let tr = EditorState.create({ doc }).tr
  for (const sign of ['|', '[', ']']) {
    tr.doc.descendants((node, position) => {
      const index = node.isText ? node.text!.indexOf(sign) : -1
      if (index >= 0) spots[sign] ??= position + index
    })
    const spot = spots[sign]
    if (spot !== undefined) tr = tr.delete(spot, spot + 1)
  }
  if (spots['|'] !== undefined) tr.setSelection(TextSelection.create(tr.doc, spots['|']))
  else if (spots['['] !== undefined && spots[']'] !== undefined) tr.setSelection(TextSelection.between(tr.doc.resolve(spots['[']), tr.doc.resolve(spots[']'])))
  const state = EditorState.create({ doc: tr.doc, selection: tr.selection })
  return { texts, tr: state.tr }
}

/** The text after a command, with `|` where the cursor is. */
function shown({ texts, tr }: { texts: BlockDocument; tr: Transaction }): string {
  if (tr.selection instanceof TextSelection) tr.insertText('|', tr.selection.head)
  tr.doc.check()
  return texts.write(tr.doc)
}

describe('moving', () => {
  it('goes past the neighbour and says where it is', () => {
    const it_ = open(all(p('One'), p('T|wo'), p('Three')))
    expect(moveBlocks(it_.tr, it_.texts, 'up')).toEqual({ kind: 'moved', place: 1, total: 3 })
    expect(shown(it_)).toBe(all(p('T|wo'), p('One'), p('Three')))
  })

  it('takes every selected block along', () => {
    const it_ = open(all(p('O[ne'), p('Tw]o'), p('Three')))
    expect(moveBlocks(it_.tr, it_.texts, 'down')).toEqual({ kind: 'moved', place: 2, total: 3 })
    expect(it_.texts.write(it_.tr.doc)).toBe(all(p('Three'), p('One'), p('Two')))
  })

  it('goes out of a group at its edge', () => {
    const it_ = open(all(group(p('One'), p('T|wo')), p('Three')))
    expect(moveBlocks(it_.tr, it_.texts, 'down').kind).toBe('out')
    expect(shown(it_)).toBe(all(group(p('One')), p('T|wo'), p('Three')))
  })

  it('goes to where it is dropped, or only a copy of it', () => {
    const moved = open(all(p('O|ne'), p('Two'), p('Three')))
    expect(dropBlocks(moved.tr, moved.texts, moved.tr.doc.content.size, false)).toBe(true)
    expect(moved.texts.write(moved.tr.doc)).toBe(all(p('Two'), p('Three'), p('One')))
    const copy = open(all(p('One'), p('Two'), p('Th|ree')))
    expect(dropBlocks(copy.tr, copy.texts, 0, true)).toBe(true)
    expect(copy.texts.write(copy.tr.doc)).toBe(all(p('Three'), p('One'), p('Two'), p('Three')))
  })

  it('puts a copy beside a block, but no item of a list, and nothing beside itself', () => {
    const copy = open(all(p('One'), p('T|wo')))
    expect(dropBeside(copy.tr, copy.texts, { position: 0, side: 'start' }, true)).toBe(true)
    const row = group(p('Two'), p('One')).replace('wp:group -->', 'wp:group {"layout":{"type":"flex","flexWrap":"nowrap"}} -->')
    expect(copy.texts.write(copy.tr.doc)).toBe(all(row, p('Two')))
    const only = open(all(p('One'), list(item('t|wo'), item('three'))))
    expect(dropBeside(only.tr, only.texts, { position: 0, side: 'start' }, false)).toBe(false)
    const own = open(all(p('O|ne'), p('Two')))
    expect(dropBeside(own.tr, own.texts, { position: 0, side: 'end' }, false)).toBe(false)
    expect(only.tr.docChanged || own.tr.docChanged).toBe(false)
  })

  it('stays where it is at the end of the text, and an item in its list', () => {
    const last = open(p('O|ne'))
    expect(moveBlocks(last.tr, last.texts, 'down').kind).toBe('stuck')
    const only = open(list(item('o|ne')))
    expect(moveBlocks(only.tr, only.texts, 'up').kind).toBe('stuck')
    expect(only.tr.docChanged).toBe(false)
  })
})

describe('adding and removing', () => {
  it('takes a list away with its last item, and leaves a line to write in', () => {
    const it_ = open(list(item('o|ne')))
    expect(removeBlocks(it_.tr, it_.texts)).toBe(true)
    expect(it_.texts.isEmpty(it_.tr.doc)).toBe(true)
  })

  it('leaves an emptied group standing', () => {
    const it_ = open(all(p('One'), group(p('T|wo'))))
    removeBlocks(it_.tr, it_.texts)
    expect(it_.texts.write(it_.tr.doc)).toBe(all(p('One'), group()))
  })

  it('repeats blocks below and selects the new ones', () => {
    const it_ = open(all(p('O[ne'), p('Tw]o')))
    expect(repeatBlocks(it_.tr, it_.texts)).toBe(true)
    expect(it_.texts.write(it_.tr.doc)).toBe(all(p('One'), p('Two'), p('One'), p('Two')))
    expect(it_.tr.selection).toBeInstanceOf(BlockSelection)
    expect(chosenBlocks(it_.tr.selection)).toMatchObject({ from: 2, to: 4 })
  })

  it('puts a new block into an empty line, and else below', () => {
    const empty = open(all(p('One'), p('|')))
    insertBlocks(empty.tr, empty.texts, [freshBlock(empty.texts, empty.tr, 'core/heading')!])
    expect(empty.texts.write(empty.tr.doc)).toBe(all(p('One'), h('')))
    const full = open(all(p('O|ne'), p('Two')))
    insertBlocks(full.tr, full.texts, [freshBlock(full.texts, full.tr, 'core/heading')!])
    expect(full.texts.write(full.tr.doc)).toBe(all(p('One'), h(''), p('Two')))
  })

  it('puts a block that may not stand in a list below the list', () => {
    const it_ = open(list(item('o|ne'), item('two')))
    insertBlocks(it_.tr, it_.texts, [freshBlock(it_.texts, it_.tr, 'core/heading')!])
    expect(it_.texts.write(it_.tr.doc)).toBe(all(list(item('one'), item('two')), h('')))
  })

  it('makes a new list with an item, and a new line of the kind that fits', () => {
    const it_ = open(list(item('o|ne')))
    expect(it_.texts.codeOf([freshBlock(it_.texts, it_.tr, 'core/list')!])).toBe(list(item('')))
    addLine(it_.tr, it_.texts, 'before')
    expect(shown(it_)).toBe(list(item('|'), item('one')))
  })

  it('leaves a new list empty when its items are not offered', () => {
    const quiet = testBlocks().map((block) => (block.type.name === 'core/list-item' ? { ...block, isOffered: false } : block))
    const texts = new BlockDocument(quiet)
    const { tr } = EditorState.create({ schema: getSchema(documentExtensions(quiet)) })
    expect(texts.codeOf([freshBlock(texts, tr, 'core/list')!])).toBe(list())
  })
})

describe('groups and other kinds', () => {
  it('puts blocks into a group and takes them out again', () => {
    const it_ = open(all(p('O[ne'), p('Tw]o'), p('Three')))
    expect(groupBlocks(it_.tr, it_.texts)).toBe(true)
    const grouped = it_.texts.write(it_.tr.doc)
    expect(grouped).toContain('{"layout":{"type":"constrained"}}')
    expect(it_.tr.selection).toBeInstanceOf(NodeSelection)
    expect(ungroupBlock(it_.tr, it_.texts)).toBe(true)
    expect(it_.texts.write(it_.tr.doc)).toBe(all(p('One'), p('Two'), p('Three')))
  })

  it('leaves HTML in no block out of a group', () => {
    const it_ = open(all('<hr>', group(p('One'))))
    it_.tr.setSelection(NodeSelection.create(it_.tr.doc, 0))
    expect(groupBlocks(it_.tr, it_.texts)).toBe(false)
    expect(dropBlocks(it_.tr, it_.texts, 3, false)).toBe(false)
    expect(dropBlocks(it_.tr, it_.texts, it_.tr.doc.content.size, false)).toBe(true)
  })

  it('does not take a quote apart that would lose who said it', () => {
    const it_ = open(quote('Alex', p('One')))
    it_.tr.setSelection(NodeSelection.create(it_.tr.doc, 0))
    expect(ungroupBlock(it_.tr, it_.texts)).toBe(false)
  })

  it('makes one list of several paragraphs', () => {
    const it_ = open(all(p('O[ne'), p('Tw]o')))
    expect(turnChoices(it_.tr, it_.texts)).toEqual(['core/heading', 'core/list'])
    expect(turnInto(it_.tr, it_.texts, 'core/list')).toBe(true)
    expect(it_.texts.write(it_.tr.doc)).toBe(list(item('One'), item('Two')))
  })

  it('keeps the cursor at its letter', () => {
    const it_ = open(p('On|e'))
    turnInto(it_.tr, it_.texts, 'core/heading')
    expect(shown(it_)).toBe(h('On|e'))
  })

  it('changes a setting and takes it away again', () => {
    const it_ = open(p('One'))
    expect(changeValues(it_.tr, 0, { align: 'wide' })).toBe(true)
    expect(it_.texts.write(it_.tr.doc)).toBe(p('One', '{"align":"wide"}'))
    expect(changeValues(it_.tr, 0, { align: undefined })).toBe(true)
    expect(it_.texts.write(it_.tr.doc)).toBe(p('One'))
    expect(changeValues(it_.tr, 0, { align: undefined })).toBe(false)
  })
})

describe('an item without its list', () => {
  const itemType = schema.nodes[nodeName('core/list-item')]!

  it('opens in a group and gets neighbours there', () => {
    const it_ = open(group(item('o|ne'), p('Two')))
    expect(takes(chosenBlocks(it_.tr.selection).parent, itemType)).toBe(true)
    expect(splitLine(it_.tr, it_.texts)).toBe(true)
    expect(shown(it_)).toBe(group(item('o'), item('|ne'), p('Two')))
  })

  it('does not come into a group from elsewhere', () => {
    const it_ = open(all(list(item('o|ne'), item('two')), group(p('Three'))))
    let place = -1
    it_.tr.doc.descendants((node, position) => { if (node.text === 'Three') place = position - 2 })
    const holder = it_.tr.doc.resolve(place).parent
    expect(takes(holder, itemType)).toBe(false)
    expect(takes(holder, schema.nodes[nodeName('core/list')]!)).toBe(true)
    expect(dropBlocks(it_.tr, it_.texts, place, false)).toBe(false)
  })

  it('puts its words into a line when it is pasted there', () => {
    const it_ = open(p('One|two'))
    expect(pasteBlocks(it_.tr, it_.texts, it_.texts.nodesOf(item('a'), schema))).toBe(true)
    expect(it_.texts.write(it_.tr.doc)).toBe(p('Oneatwo'))
  })

  it('brings a list along when it is pasted between other blocks', () => {
    const it_ = open(all(p('One'), p('|')))
    expect(pasteBlocks(it_.tr, it_.texts, it_.texts.nodesOf(all(item('a'), item('b')), schema))).toBe(true)
    expect(it_.texts.write(it_.tr.doc)).toBe(all(p('One'), list(item('a'), item('b'))))
  })
})

describe('Enter', () => {
  it.each([
    ['in the middle', p('One| two'), all(p('One'), p('| two'))],
    ['at the end of a heading', h('One|'), all(h('One'), p('|'))],
    ['at the start of a heading', h('|One'), all(p(''), h('|One'))],
    ['in the middle of a heading', h('One| two'), all(h('One'), p('| two'))],
    ['in an item', list(item('one|')), list(item('one'), item('|'))],
    ['in an item with a list in it', list(item('one|', list(item('two')))), list(item('one'), item('|', list(item('two'))))],
    ['in the empty last item', list(item('one'), item('|')), all(list(item('one')), p('|'))],
    ['in an empty item between others', list(item('one'), item('|'), item('two')), all(list(item('one')), p('|'), list(item('two')))],
    ['in an empty item of a list in a list', list(item('one', list(item('two'), item('|')))), list(item('one', list(item('two'))), item('|'))],
    ['in the empty last line of a group', group(p('One'), p('|')), all(group(p('One')), p('|'))],
    ['in code', code('one|'), code('one\n|')],
    ['for the third time in code', code('one\n\n|'), all(code('one'), p('|'))],
    ['in the only line of a quote', quote('', p('|')), all(quote(''), p('|'))],
    ['in the name under a quote', quote('Al|ex', p('One')), quote('Al<br>|ex', p('One'))],
    ['behind who said it', all(quote('Alex|', p('One')), p('Two')), all(quote('Alex', p('One')), p('|'), p('Two'))],
  ])('%s', (_, before, after) => {
    const it_ = open(before)
    expect(splitLine(it_.tr, it_.texts)).toBe(true)
    expect(shown(it_)).toBe(after)
  })
})

describe('Backspace', () => {
  it.each([
    ['joins two lines', all(p('One'), p('|two')), p('One|two')],
    ['joins a paragraph to a heading', all(h('One'), p('|two')), h('One|two')],
    ['takes an empty line away', all(p('One'), p('|')), p('One|')],
    ['makes a line of the first heading', all(h('|One'), p('two')), all(p('|One'), p('two'))],
    ['takes the first item out of its list', list(item('|one'), item('two')), all(p('|one'), list(item('two')))],
    ['joins an item to the one before', list(item('one'), item('|two')), list(item('one|two'))],
    ['goes on in the last item of a list', all(list(item('one')), p('|two')), list(item('one|two'))],
    ['joins the first item in an item to that one', list(item('one', list(item('|two')))), list(item('one|two'))],
    ['takes a quote away and keeps what is in it', quote('', p('|One'), p('two')), all(p('|One'), p('two'))],
    ['joins a line of code to the text before', all(p('One'), code('|two\nthree')), p('One|two<br>three')],
    ['leaves the name under a quote alone', quote('|Alex', p('One')), quote('|Alex', p('One'))],
    ['takes the first line out of a group', group(p('|One'), p('two')), all(p('|One'), group(p('two')))],
    ['does nothing in the only line of a group', all(group(p('|One')), p('two')), all(group(p('|One')), p('two'))],
    ['does nothing in the only empty line of a group', group(p('|')), group(p('|'))],
  ])('%s', (_, before, after) => {
    const it_ = open(before)
    expect(joinBefore(it_.tr, it_.texts)).toBe(true)
    expect(shown(it_)).toBe(after)
  })

  it.each(['Title', ''])('takes the first line out from under a title, and leaves the title: %s', (title) => {
    const box = (...inside: string[]) => `<!-- wp:details -->\n<details class="wp-block-details"><summary>${title}</summary>${all(...inside)}</details>\n<!-- /wp:details -->`
    const it_ = open(all(box(p('|in'), p('more')), p('After')), textBlocks())
    expect(joinBefore(it_.tr, it_.texts)).toBe(true)
    expect(shown(it_)).toBe(all(p('|in'), box(p('more')), p('After')))
    const alone = open(box(p('|in')), textBlocks())
    expect(joinBefore(alone.tr, alone.texts)).toBe(true)
    expect(shown(alone)).toBe(all(p('|in'), box()))
    const only = open(all(box(p('in|')), p('After')), textBlocks())
    expect(joinAfter(only.tr, only.texts)).toBe(true)
    expect(only.tr.docChanged).toBe(false)
  })

  it('selects a group before it goes into it', () => {
    const it_ = open(all(group(p('One')), p('|two')))
    joinBefore(it_.tr, it_.texts)
    expect(it_.tr.selection).toBeInstanceOf(NodeSelection)
    expect(it_.tr.docChanged).toBe(false)
  })
})

describe('Delete', () => {
  it('selects the group at the end of its last line', () => {
    const it_ = open(all(p('One'), group(p('two|')), p('three')))
    expect(joinAfter(it_.tr, it_.texts)).toBe(true)
    expect(it_.tr.docChanged).toBe(false)
    expect((it_.tr.selection as NodeSelection).node.type.name).toBe(nodeName('core/group'))
  })

  it.each([
    ['joins the next line', all(p('One|'), p('two')), p('One|two')],
    ['takes an empty line away', all(p('|'), h('Two')), h('|Two')],
    ['brings the text below into the list', all(list(item('one|')), p('two')), list(item('one|'), item('two'))],
    ['brings it into the outer list', all(list(item('one', list(item('two|')))), p('three')), list(item('one', list(item('two|'))), item('three'))],
    ['brings the block below into a quote', all(quote('', p('One|')), p('Two')), quote('', p('One|'), p('Two'))],
    ['joins the item below to the last one inside', list(item('one', list(item('two|'))), item('three')), list(item('one', list(item('two|three'))))],
    ['joins the next text to code', all(code('One|'), p('two')), code('One|\n\ntwo')],
    ['keeps formats and line breaks in code', all(code('One|'), p('<strong>two</strong><br>three')), code('One|\n\n<strong>two</strong>\nthree')],
    ['joins code to a text', all(p('One|'), code('two\n<em>three</em>')), p('One|two<br><em>three</em>')],
    ['takes empty code away', all(code('|'), p('two')), p('|two')],
    ['joins the next item', list(item('one|'), item('two')), list(item('one|two'))],
  ])('%s', (_, before, after) => {
    const it_ = open(before)
    expect(joinAfter(it_.tr, it_.texts)).toBe(true)
    expect(shown(it_)).toBe(after)
  })
})

describe('letters marked over several blocks', () => {
  it.each([
    ['lines of a text', all(p('O[ne'), h('Two'), p('Th]ree')), p('O|ree')],
    ['a paragraph and an item', all(p('O[ne'), list(item('Two'), item('Th]ree'))), p('O|ree')],
    ['items with a list in the last one', list(item('O[ne'), item('T]wo', list(item('in')))), list(item('O|wo', list(item('in'))))],
    ['a line and the name under a quote', all(p('O[ne'), quote('W]ho', p('Two'))), all(p('O|'), quote('ho'))],
    ['a line and a cell', all(p('O[ne'), saved.row(['T]wo', 'x'])), all(p('O|'), saved.row(['wo', 'x']))],
  ])('go, and what is left joins where it can: %s', (_, before, after) => {
    const it_ = open(before)
    expect(eraseAcross(it_.tr, it_.texts)).toBe(true)
    expect(shown(it_)).toBe(after)
  })

  it('leave two blocks at Enter', () => {
    const it_ = open(all(p('O[ne'), p('Two'), h('Th]ree')))
    expect(splitLine(it_.tr, it_.texts)).toBe(true)
    expect(shown(it_)).toBe(all(p('O'), h('|ree')))
  })

  it('leave a part that its block needs, without its words', () => {
    const it_ = open(all(p('O[ne'), h('Two'), p('Th]ree')))
    const texts = new BlockDocument(testBlocks().map((block) => (block.type.name === 'core/heading' ? { ...block, isFixed: true } : block)))
    expect(clearBlocks(it_.tr, texts)).toBe(false)
    expect(eraseAcross(it_.tr, texts)).toBe(true)
    expect(shown(it_)).toBe(all(p('O|ree'), h('')))
  })

  it('are no matter of one line', () => {
    const it_ = open(p('O[n]e'))
    expect(eraseAcross(it_.tr, it_.texts)).toBe(false)
  })
})

describe('several lines', () => {
  it('become headings together, and keep the selection', () => {
    const it_ = open(all(p('O[ne'), code('x'), p('Tw]o')))
    const { from, to } = it_.tr.selection
    expect(changeLines(it_.tr, it_.texts, 2)).toBe(true)
    expect([it_.tr.selection.from, it_.tr.selection.to]).toEqual([from, to])
    expect(it_.texts.write(it_.tr.doc)).toBe(all(h('One'), code('x'), h('Two')))
    expect(changeLines(it_.tr, it_.texts, 2)).toBe(false)
    expect(changeLines(it_.tr, it_.texts, null)).toBe(true)
    expect(it_.texts.write(it_.tr.doc)).toBe(all(p('One'), code('x'), p('Two')))
  })

  it('leave one empty line', () => {
    const it_ = open(all(group(p('O[ne'), h('Tw]o')), p('Three')))
    expect(clearBlocks(it_.tr, it_.texts)).toBe(true)
    expect(shown(it_)).toBe(all(group(p('|')), p('Three')))
  })
})
