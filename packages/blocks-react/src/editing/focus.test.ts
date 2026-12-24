// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { documentExtensions } from '../document/schema'
import { testBlocks } from '../test-blocks'
import { backToText } from './focus'

function open() {
  const editor = new Editor({ extensions: documentExtensions(testBlocks()) })
  onTestFinished(() => editor.destroy())
  return editor
}

describe('a window that closes', () => {
  it('gives the focus to the text', () => {
    const editor = open()
    const focus = vi.spyOn(editor.view, 'focus')
    const event = new Event('close', { cancelable: true })
    backToText(editor)(event)
    expect(focus).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('does nothing when the editor is gone', () => {
    const editor = open()
    editor.destroy()
    expect(() => backToText(editor)(new Event('close'))).not.toThrow()
  })
})
