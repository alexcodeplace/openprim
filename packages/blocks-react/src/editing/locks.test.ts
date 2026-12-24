// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { BlockDocument } from '../document/block-document'
import { nodeName } from '../document/names'
import { documentExtensions } from '../document/schema'
import { saved, testBlocks } from '../test-blocks'
import { listKeys } from '../text/list-keys'
import { dropBeside } from './beside'
import { selectBlocks } from './block-selection'
import { dropBlocks, pasteBlocks } from './clipboard'
import { addLine, changeValues, groupBlocks, insertBlocks, moveBlocks, removeBlocks, repeatBlocks, ungroupBlock } from './commands'
import { change, redoLast, undoHistory, undoLast } from './history'
import { chosenLock, freely, lockAt, lockKeeper } from './locks'
import { eraseAcross, joinBefore, splitLine } from './writing'

const { paragraph: p, group, heading: h, list, item } = saved
const all = (...content: string[]) => content.join('\n\n')
const lock = (move: boolean, remove: boolean) => `{"lock":{"move":${move},"remove":${remove}}}`
const inside = (templateLock: string, ...children: string[]) => group(...children).replace('wp:group', `wp:group {"templateLock":${templateLock}}`)

function open(content: string) {
  const blocks = testBlocks()
  const texts = new BlockDocument(blocks)
  const onRefused = vi.fn()
  const editor = new Editor({ extensions: [...documentExtensions(blocks), undoHistory, lockKeeper(onRefused), listKeys] })
  onTestFinished(() => editor.destroy())
  editor.view.dispatch(freely(editor.state.tr).replaceWith(0, editor.state.doc.content.size, texts.read(content, editor.schema).content))
  const place = (words: string) => {
    let found = -1
    editor.state.doc.descendants((node, position) => { if (found < 0 && node.isText && node.text!.includes(words)) found = position + node.text!.indexOf(words) })
    return found
  }
  /** Puts the cursor before these words, or marks from there to before the others. */
  const go = (words: string, to = words) => editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, place(words), place(to))))
  return { editor, texts, go, onRefused, now: () => texts.write(editor.state.doc) }
}

describe('a block that is locked by itself', () => {
  const both = all(p('One'), p('Two', lock(true, true)), p('Three'))

  it('stays with every way of deleting', () => {
    const { editor, texts, go, now, onRefused } = open(both)
    go('Two')
    expect(change(editor, (tr) => removeBlocks(tr, texts))).toBe(false)
    expect(change(editor, (tr) => joinBefore(tr, texts))).toBe(false)
    go('One', 'Three')
    expect(change(editor, (tr) => eraseAcross(tr, texts))).toBe(false)
    editor.commands.deleteSelection()
    change(editor, (tr) => { selectBlocks(tr, 0, tr.doc.content.size) })
    expect(change(editor, (tr) => pasteBlocks(tr, texts, texts.nodesOf(p('x'), editor.schema)))).toBe(false)
    expect(now()).toBe(both)
    expect(onRefused).toHaveBeenCalledTimes(5)
  })

  it('stays with every way of moving, also when the others move', () => {
    const { editor, texts, go, now } = open(both)
    go('Two')
    expect(change(editor, (tr) => moveBlocks(tr, texts, 'up'))).toEqual({ kind: 'locked' })
    expect(change(editor, (tr) => dropBlocks(tr, texts, 0, false))).toBe(false)
    expect(change(editor, (tr) => groupBlocks(tr, texts))).toBe(false)
    expect(change(editor, (tr) => dropBeside(tr, texts, { position: 0, side: 'end' }, false))).toBe(false)
    go('One')
    // The block that another one is put beside goes into a row, too.
    expect(change(editor, (tr) => dropBeside(tr, texts, { position: tr.doc.firstChild!.nodeSize, side: 'end' }, false))).toBe(false)
    expect(now()).toBe(both)
    go('One')
    expect(change(editor, (tr) => moveBlocks(tr, texts, 'down'))).toMatchObject({ kind: 'moved' })
  })

  it('is not put beside another one, and that is said once', () => {
    const { editor, texts, go, onRefused } = open(both)
    go('Two')
    change(editor, (tr) => dropBeside(tr, texts, { position: 0, side: 'end' }, false))
    // Whoever dropped it says why. The lock would say it a second time.
    expect(onRefused).not.toHaveBeenCalled()
    go('One')
    change(editor, (tr) => dropBeside(tr, texts, { position: tr.doc.firstChild!.nodeSize, side: 'end' }, false))
    expect(onRefused).toHaveBeenCalledTimes(1)
  })

  it('takes words, new settings and neighbours', () => {
    const { editor, texts, go, now } = open(both)
    go('Two')
    editor.commands.insertContent('x')
    expect(change(editor, (tr) => addLine(tr, texts, 'after'))).toBe(true)
    go('xTwo')
    expect(change(editor, (tr) => changeValues(tr, editor.state.selection.$from.before(1), { lock: undefined }))).toBe(true)
    expect(now()).toBe(all(p('One'), p('xTwo'), p(''), p('Three')))
    expect(change(editor, (tr) => removeBlocks(tr, texts))).toBe(true)
  })

  it('can be deleted and joined when only its place is locked', () => {
    const { editor, texts, go, now } = open(all(p('One'), p('Two', lock(true, false))))
    go('Two')
    expect(change(editor, (tr) => joinBefore(tr, texts))).toBe(true)
    expect(now()).toBe(p('OneTwo'))
  })

  it('gives its lock to no other block when it is split', () => {
    const { editor, texts, go, now } = open(p('OneTwo', lock(false, true)))
    go('Two')
    expect(change(editor, (tr) => splitLine(tr, texts))).toBe(true)
    expect(now()).toBe(all(p('One', lock(false, true)), p('Two')))
  })

  it('answers a key that it refuses, and says it once', () => {
    const content = list(item('one'), item('two')).replace('wp:list -->', 'wp:list {"templateLock":"all"} -->')
    const { editor, go, now, onRefused } = open(content)
    go('two')
    expect(editor.view.someProp('handleKeyDown', (use) => use(editor.view, new KeyboardEvent('keydown', { key: 'Tab' })))).toBe(true)
    expect(now()).toBe(content)
    expect(onRefused).toHaveBeenCalledTimes(1)
  })

  it('comes back with undo, and goes with code that somebody writes', () => {
    const { editor, texts, go, now } = open(both)
    go('Two')
    change(editor, (tr) => { freely(tr).delete(0, tr.doc.content.size) })
    expect(now()).toBe('')
    expect(undoLast(editor)).toBe(true)
    expect(now()).toBe(both)
    expect(redoLast(editor)).toBe(true)
    expect(texts.isEmpty(editor.state.doc)).toBe(true)
  })
})

describe('blocks in one that locks them', () => {
  it.each(['"all"', '"contentOnly"'])('stay as they are: %s', (kind) => {
    const content = all(inside(kind, p('One'), h('Two')), p('Three'))
    const { editor, texts, go, now } = open(content)
    go('Two')
    expect(change(editor, (tr) => removeBlocks(tr, texts))).toBe(false)
    expect(change(editor, (tr) => moveBlocks(tr, texts, 'up'))).toEqual({ kind: 'locked' })
    expect(change(editor, (tr) => addLine(tr, texts, 'after'))).toBe(false)
    expect(change(editor, (tr) => repeatBlocks(tr, texts))).toBe(false)
    expect(change(editor, (tr) => joinBefore(tr, texts))).toBe(false)
    go('Three')
    expect(change(editor, (tr) => dropBlocks(tr, texts, 2, false))).toBe(false)
    expect(now()).toBe(content)
  })

  it('can change places when only their number is locked', () => {
    const { editor, texts, go, now } = open(inside('"insert"', p('One'), p('Two')))
    go('Two')
    expect(chosenLock(editor.state.selection)).toEqual({ move: false, remove: true, insert: true })
    expect(change(editor, (tr) => moveBlocks(tr, texts, 'up'))).toMatchObject({ kind: 'moved' })
    expect(now()).toBe(inside('"insert"', p('Two'), p('One')))
    expect(change(editor, (tr) => moveBlocks(tr, texts, 'up'))).toBeNull()
  })

  it('are free when the nearest block says so, or they do themselves', () => {
    const { editor, texts, go } = open(inside('"all"', inside('false', p('One'), p('Two')), p('Three', lock(false, false))))
    go('One')
    expect(change(editor, (tr) => removeBlocks(tr, texts))).toBe(true)
    let position = -1
    editor.state.doc.descendants((node, at) => { if (node.textContent === 'Three' && node.type.name === nodeName('core/paragraph')) position = at })
    expect(lockAt(editor.state.doc, position)).toEqual({ move: false, remove: false, isFromAround: true })
  })

  it('go together with the block around them', () => {
    const { editor, texts, now } = open(all(inside('"all"', p('One')), p('Two')))
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)))
    expect(change(editor, (tr) => ungroupBlock(tr, texts))).toBe(false)
    expect(change(editor, (tr) => removeBlocks(tr, texts))).toBe(true)
    expect(now()).toBe(p('Two'))
  })

  it('can be copied with it, and the copy can go again', () => {
    const { editor, texts, now } = open(inside('"all"', p('One')))
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)))
    expect(change(editor, (tr) => repeatBlocks(tr, texts))).toBe(true)
    expect(now()).toBe(all(inside('"all"', p('One')), inside('"all"', p('One'))))
    expect(change(editor, (tr) => removeBlocks(tr, texts))).toBe(true)
    expect(now()).toBe(inside('"all"', p('One')))
  })

  it('let new blocks go below the locked one', () => {
    const { editor, texts, go, now } = open(inside('"all"', p('One')))
    go('One')
    change(editor, (tr) => insertBlocks(tr, texts, texts.nodesOf(p('New'), editor.schema)))
    expect(now()).toBe(all(inside('"all"', p('One')), p('New')))  })
})
