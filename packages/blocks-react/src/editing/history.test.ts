// @vitest-environment jsdom
import type { Attributes } from '@openprim/blocks'
import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { documentExtensions } from '../document/schema'
import { testBlocks } from '../test-blocks'
import { changeValues } from './commands'
import { answer, asTyping, change, undoHistory, undoLast } from './history'

function open(words: string) {
  const editor = new Editor({ extensions: [...documentExtensions(testBlocks()), undoHistory] })
  onTestFinished(() => editor.destroy())
  change(editor, (tr) => { tr.insertText(words, 2) })
  return editor
}

describe('a change', () => {
  it.each([false, null])('that says it did nothing does nothing: %s', (result) => {
    const editor = open('One')
    expect(change(editor, (tr) => {
      tr.delete(2, 5)
      return result
    })).toBe(result)
    expect(editor.state.doc.textContent).toBe('One')
  })

  it('can answer with the place at the start of the text, and is one step', () => {
    const editor = open('One')
    expect(change(editor, (tr) => {
      tr.delete(2, 3).insertText('T', 2)
      return 0
    })).toBe(0)
    expect(editor.state.doc.textContent).toBe('Tne')
    expect(undoLast(editor)).toBe(true)
    expect(editor.state.doc.textContent).toBe('One')
  })

  it('leaves a key to others only when it did nothing', () => {
    const editor = open('One')
    expect(answer(editor, () => false)).toBe(false)
    expect(answer(editor, () => true)).toBe(true)
  })
})

describe('letters in a field', () => {
  afterEach(() => { vi.useRealTimers() })

  const put = (editor: Editor, values: Attributes) => () => { change(editor, (tr) => changeValues(tr, 0, values)) }
  const valuesIn = (editor: Editor) => editor.state.doc.firstChild!.attrs.values as Attributes

  it('are one step until somebody stops for a moment', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const editor = open('One')
    const field = {}
    asTyping(field, put(editor, { anchor: 'a' }))
    asTyping(field, put(editor, { anchor: 'ab' }))
    vi.setSystemTime(Date.now() + 1000)
    asTyping(field, put(editor, { anchor: 'abc' }))
    asTyping(field, put(editor, { anchor: 'abcd' }))
    undoLast(editor)
    expect(valuesIn(editor)).toEqual({ anchor: 'ab' })
    undoLast(editor)
    expect(valuesIn(editor)).toEqual({})
    expect(editor.state.doc.textContent).toBe('One')
  })

  it('do not go on with those of another field', () => {
    const editor = open('One')
    asTyping({}, put(editor, { anchor: 'a' }))
    asTyping({}, put(editor, { className: 'x' }))
    undoLast(editor)
    expect(valuesIn(editor)).toEqual({ anchor: 'a' })
  })

  it('do not go on when something else changed', () => {
    const editor = open('One')
    const field = {}
    asTyping(field, put(editor, { anchor: 'a' }))
    change(editor, (tr) => { tr.insertText('!', 5) })
    asTyping(field, put(editor, { anchor: 'ab' }))
    undoLast(editor)
    expect(valuesIn(editor)).toEqual({ anchor: 'a' })
    expect(editor.state.doc.textContent).toBe('One!')
  })

  it('are told when undo takes them back', () => {
    const editor = open('One')
    const onUndo = vi.fn()
    asTyping({ onUndo }, put(editor, { anchor: 'a' }))
    expect(onUndo).not.toHaveBeenCalled()
    undoLast(editor)
    expect(onUndo).toHaveBeenCalledTimes(1)
  })

  it('say whether they changed the text', () => {
    const editor = open('One')
    expect(asTyping({}, put(editor, { anchor: 'a' }))).toBe(true)
    expect(asTyping({}, put(editor, { anchor: 'a' }))).toBe(false)
  })
})
