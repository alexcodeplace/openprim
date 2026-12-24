// @vitest-environment jsdom
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { CLOSED, nodeName } from '../document/names'
import { saved, testBlocks } from '../test-blocks'
import type { BlockEditorProps, EditorBlock, HostFile, HostPattern, NewPattern } from '../types'
import { BlockEditor } from './BlockEditor'

const { paragraph: p, heading: h, code, group, list, item, image, quote, row } = saved
const all = (...content: string[]) => content.join('\n\n')
const UNKNOWN = '<!-- wp:acme/map {"zoom":3} -->\n<div>Map</div>\n<!-- /wp:acme/map -->'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function open(content: string, props: Partial<BlockEditorProps> = {}) {
  const onChange = vi.fn<(content: string) => void>()
  function Field({ next }: { next?: string }) {
    const [value, setValue] = useState(content)
    return (
      <BlockEditor
        aria-label="Text"
        blocks={testBlocks()}
        {...props}
        value={next ?? value}
        onValueChange={(changed) => {
          onChange(changed)
          setValue(changed)
        }}
      />
    )
  }
  const { container, rerender } = render(<Field />)
  const text = await screen.findByRole('textbox', { name: 'Text' })
  const { editor } = text as HTMLElement & { editor: Editor }
  act(() => editor.view.focus())
  fireEvent.focusIn(text)
  /** Puts the cursor behind these words, or selects them. */
  const go = (words: string, isAll = false) => act(() => {
    let from = -1
    editor.state.doc.descendants((node, position) => {
      const index = node.isText ? node.text!.indexOf(words) : -1
      if (from < 0 && index >= 0) from = position + index
    })
    if (from < 0) throw new Error(`Not in the text: ${words}`)
    const to = from + words.length
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, isAll ? from : to, to)))
  })
  /** Marks from behind the first of these words to behind the last one, in the order of the text. */
  const mark = (from: string, to: string, skip = 1) => act(() => {
    const found: number[] = []
    editor.state.doc.descendants((node, position) => { if (node.isText && node.text!.startsWith(found.length === 0 ? from : to)) found.push(position + (found.length === 0 ? from : to).length) })
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, found[0]!, found[skip]!)))
  })
  /** Selects a whole block, as a click on its frame does. */
  const select = (name: string, index = 0) => act(() => {
    const found: number[] = []
    editor.state.doc.descendants((node, position) => { if (node.type.name === nodeName(name)) found.push(position) })
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, found[index]!)))
  })
  const press = (key: string, more: object = {}) => { fireEvent.keyDown(text, { key, ...more }) }
  /** As the browser says it: every letter by itself. */
  const type = (words: string) => {
    for (const letter of words) act(() => {
      const { view, state } = editor
      const { from, to } = state.selection
      if (!view.someProp('handleTextInput', (use) => use(view, from, to, letter, () => state.tr.insertText(letter, from, to)))) view.dispatch(state.tr.insertText(letter, from, to))
    })
  }
  const clipboard = (kind: 'copy' | 'cut' | 'paste', data: Record<string, string> = {}, files: File[] = []) => {
    const store = { ...data }
    const event = new Event(kind, { bubbles: true, cancelable: true })
    Object.assign(event, {
      clipboardData: { files, getData: (name: string) => store[name] ?? '', setData: (name: string, value: string) => { store[name] = value }, clearData: () => undefined },
    })
    act(() => { text.dispatchEvent(event) })
    return store
  }
  return { onChange, text, editor, go, mark, select, press, type, clipboard, container, put: (next: string) => rerender(<Field next={next} />), last: () => onChange.mock.lastCall?.[0] }
}

type Opened = Awaited<ReturnType<typeof open>>

describe('the content', () => {
  it('says nothing when it opens, and brings every character back after undo', async () => {
    const content = `\n${p('One <b>two</b>')}\n\n\n${UNKNOWN}\n`
    const { onChange, go, type, press, last } = await open(content)
    expect(onChange).not.toHaveBeenCalled()
    go('One')
    type('!')
    expect(last()).toBe(content.replace('One', 'One!'))
    press('z', { ctrlKey: true })
    expect(last()).toBe(content)
  })

  it('takes another text from the app, which undo does not take back', async () => {
    const { text, put, onChange, press } = await open(p('One'))
    put(p('Two'))
    expect(text).toHaveTextContent('Two')
    press('z', { ctrlKey: true })
    expect(text).toHaveTextContent('Two')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps what is typed when the app gives an older text back late', async () => {
    const { put, type, go, press, last } = await open(p('One'))
    // From here on the app keeps this value.
    put(p('One'))
    go('One')
    type('ab')
    put(p('Onea'))
    type('c')
    expect(last()).toBe(p('Oneabc'))
    press('z', { ctrlKey: true })
    expect(last()).toBe(p('One'))
  })

  it('takes an older text when the app stays with it, and also what comes after that', async () => {
    const { put, type, go, editor } = await open(p('One'))
    put(p('One'))
    go('One')
    vi.useFakeTimers()
    type('ab')
    put(p('Onea'))
    expect(editor.state.doc.textContent).toBe('Oneab')
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(editor.state.doc.textContent).toBe('Onea')
    put(p('Oneab'))
    expect(editor.state.doc.textContent).toBe('Oneab')
  })

  it('waits as long as somebody types, and forgets an older text when the newer one comes', async () => {
    const { put, type, go, press, last, editor } = await open(p('One'))
    put(p('One'))
    go('One')
    vi.useFakeTimers()
    type('ab')
    put(p('Onea'))
    act(() => { vi.advanceTimersByTime(1500) })
    type('c')
    act(() => { vi.advanceTimersByTime(1500) })
    put(p('Oneabc'))
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(editor.state.doc.textContent).toBe('Oneabc')
    // Another text from the app would have an undo of its own.
    press('z', { ctrlKey: true })
    expect(last()).not.toBe(p('Oneabc'))
  })

  it('shows a block that it cannot open as a closed frame', async () => {
    const { text } = await open(UNKNOWN)
    expect(within(text).getByText('Block that stays as it is: acme/map')).toBeInTheDocument()
    expect(text.querySelector('[data-closed]')).toHaveTextContent('You can move it')
  })

  it('has no tools when it is only read', async () => {
    await open(p('One'), { readOnly: true })
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(screen.getByRole('textbox')).toHaveAttribute('contenteditable', 'false')
    expect(screen.getByRole('textbox')).not.toHaveAttribute('aria-describedby')
  })
})

describe('the list of blocks', () => {
  it('opens with "/", narrows with what is typed, and puts the block into the empty line', async () => {
    const { type, press, last } = await open('')
    type('/head')
    const options = await screen.findAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual(['HeadingHeading for a test', 'Small headingSmall heading for a test'])
    press('ArrowDown')
    press('Enter')
    expect(last()).toBe('<!-- wp:heading {"level":3} -->\n<h3></h3>\n<!-- /wp:heading -->')
    expect(screen.queryByRole('listbox')).toBeNull()
    press('z', { ctrlKey: true })
    expect(last()).toBe(p('/head'))
  })

  it('opens only in an empty paragraph, and Escape leaves what was typed', async () => {
    const { go, type, press, last } = await open(all(p('and'), h('Title')))
    go('and')
    type(' /x')
    expect(screen.queryByRole('listbox')).toBeNull()
    press('Enter')
    type('/x')
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    press('Escape')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(last()).toBe(all(p('and /x'), p('/x'), h('Title')))
  })

  it('shows a few, does not choose with Tab, and goes on after a space', async () => {
    const { text, type, press, last } = await open('')
    type('/')
    expect(screen.getAllByRole('option').length).toBeLessThanOrEqual(9)
    expect(text).toHaveAttribute('aria-autocomplete', 'list')
    type('quote')
    expect(fireEvent.keyDown(text, { key: 'Tab' })).toBe(true)
    expect(last()).toBe(p('/quote'))
    type(' ')
    press('Enter')
    expect(last()).toBe(quote(''))
  })

  it('starts a new line when no block has the name', async () => {
    const { type, press, last } = await open('')
    type('/zzzz')
    await waitFor(() => expect(screen.getByText('No block found.')).toBeInTheDocument())
    press('Enter')
    expect(last()).toBe(all(p('/zzzz'), p('')))
  })

  it('opens from the button without a change in the text', async () => {
    const { onChange } = await open(p('One'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    const search = screen.getByRole('combobox', { name: 'Search blocks' })
    expect(search).toHaveFocus()
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('stays open beside the text, and adds one block below the other', async () => {
    const { last } = await open(all(p('One'), p('Two')))
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    const search = screen.getByRole('combobox', { name: 'Search blocks' })
    for (const name of ['paragraph', 'code']) {
      fireEvent.change(search, { target: { value: name } })
      fireEvent.keyDown(search, { key: 'Enter' })
    }
    expect(last()).toBe(all(p('One'), p(''), code(''), p('Two')))
    expect(search).toHaveFocus()
  })

  it('offers only what the app can do', async () => {
    const first = await open('')
    first.type('/image')
    expect(screen.queryByRole('option', { name: /^Image/ })).toBeNull()
    expect(screen.getByText('No block with this name.')).toBeInTheDocument()
  })

  it('offers a block that belongs somewhere into another one only there, however deep', async () => {
    const outside = await open(p(''))
    outside.type('/remark')
    expect(screen.queryByRole('option')).toBeNull()
    cleanup()
    const { go, press, type } = await open(quote('Who', group(p('One'))))
    go('One')
    press('Enter')
    type('/remark')
    expect(await screen.findByRole('option', { name: /^Remark/ })).toBeInTheDocument()
  })

  it('has the patterns of the app', async () => {
    const patterns = async () => [{ key: 'intro', title: 'Intro', content: all(h('Hello'), p('Words')) }]
    const { type, press, last } = await open('', { host: { patterns } })
    type('/intro')
    await screen.findByRole('option', { name: 'Intro' })
    press('Enter')
    expect(last()).toBe(all(h('Hello'), p('Words')))
  })
})

describe('keys', () => {
  it('moves, repeats and deletes a block, and says so', async () => {
    const { go, press, last } = await open(all(p('One'), p('Two')))
    go('Two')
    press('T', { ctrlKey: true, altKey: true, shiftKey: true, keyCode: 84 })
    expect(last()).toBe(all(p('Two'), p('One')))
    await waitFor(() => expect(screen.getByText('Paragraph moved up, now 1 of 2.')).toBeInTheDocument())
    press('D', { ctrlKey: true, shiftKey: true, keyCode: 68 })
    expect(last()).toBe(all(p('Two'), p('Two'), p('One')))
    press('Z', { altKey: true, shiftKey: true, keyCode: 90 })
    expect(last()).toBe(all(p('Two'), p('One')))
  })

  it.each([
    ['waits its turn', 'a copy', 'Paragraph copied.', 'role', 'status', (o: Opened) => { o.clipboard('copy') }],
    ['waits its turn', 'a cut', 'Paragraph cut.', 'role', 'status', (o: Opened) => { o.clipboard('cut') }],
    ['waits its turn', 'a move', 'Paragraph moved up, now 1 of 2.', 'role', 'status', (o: Opened) => { o.press('T', { ctrlKey: true, altKey: true, shiftKey: true, keyCode: 84 }) }],
    ['comes at once', 'bold', 'Bold on.', 'aria-live', 'assertive', (o: Opened) => { o.press('b', { ctrlKey: true }) }],
    ['comes at once', 'the code', 'Code shown.', 'aria-live', 'assertive', (o: Opened) => { o.press('M', { ctrlKey: true, altKey: true, shiftKey: true, keyCode: 77 }) }],
  ] as const)('%s for a screen reader: %s', async (_, __, message, attribute, value, act_) => {
    const opened = await open(all(p('One'), p('Two')))
    opened.go('Two')
    act_(opened)
    await waitFor(() => expect(screen.getByText(message)).toHaveAttribute(attribute, value))
  })

  it('leaves the text with Escape, and comes back to the same letter', async () => {
    const { go, press, text, editor } = await open(p('One two'))
    go('One')
    const { from } = editor.state.selection
    press('Escape')
    const page = screen.getByRole('group', { name: 'Text: page' })
    expect(page).toHaveFocus()
    fireEvent.keyDown(page, { key: 'ArrowRight' })
    fireEvent.keyDown(page, { key: 'Enter' })
    expect(text).toHaveFocus()
    expect(editor.state.selection.from).toBe(from)
  })

  it('selects several blocks with Shift, and leaves one empty line of them', async () => {
    const { press, type, last, onChange, select } = await open(all(group(p('One'), p('Two')), p('Three')))
    select('core/group')
    press('ArrowDown', { shiftKey: true })
    type('x')
    press('Escape')
    expect(onChange).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByText('2 blocks selected.')).toHaveAttribute('aria-live', 'assertive'))
    press('Enter')
    type('New')
    expect(last()).toBe(p('New'))
    press('z', { ctrlKey: true })
    press('z', { ctrlKey: true })
    expect(last()).toBe(all(group(p('One'), p('Two')), p('Three')))
  })

  it.each([
    ['Backspace', 'Ohree'],
    ['Delete', 'Ohree'],
    ['x', 'Oxhree'],
    ['Enter', null],
  ])('means only the marked letters over several blocks: %s', async (key, joined) => {
    const { mark, press, type, last, text } = await open(all(p('One'), p('Two'), p('Three')))
    mark('O', 'T', 2)
    expect(text.querySelectorAll('.blocks-selected')).toHaveLength(3)
    if (key === 'x') type(key)
    else press(key)
    expect(last()).toBe(joined === null ? all(p('O'), p('hree')) : p(joined))
  })

  it('keeps a group whose last letters go', async () => {
    const { go, press, last } = await open(group(p('One')))
    go('One', true)
    press('Backspace')
    expect(last()).toBe(group(p('')))
  })

  it.each([
    ['letters over several blocks', (o: Opened) => { o.mark('O', 'T', 2) }, p('Ohree')],
    ['a block', (o: Opened) => { o.select('core/paragraph', 1) }, all(p('One'), p('Two'), p(''), p('Three'))],
  ])('an input method does not write in the place of %s', async (_, choose, after) => {
    const opened = await open(all(p('One'), p('Two'), p('Three')))
    choose(opened)
    fireEvent.compositionStart(opened.text)
    expect(opened.last()).toBe(after)
    expect(opened.editor.state.selection).toBeInstanceOf(TextSelection)
    expect(opened.editor.state.selection.empty).toBe(true)
    fireEvent.compositionEnd(opened.text)
  })

  it('deletes the same way from a menu of the browser', async () => {
    const { mark, text, last } = await open(all(p('One'), p('Two'), p('Three')))
    mark('O', 'T', 2)
    act(() => { text.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward' })) })
    expect(last()).toBe(p('Ohree'))
  })

  it('keeps a part of another block with the keys of a Mac, too', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const blocks = testBlocks().map((block) => (block.type.name === 'core/heading' ? { ...block, isFixed: true } : block))
    const { select, press, onChange } = await open(all(p('One'), h('Two')), { blocks })
    select('core/heading')
    press('Backspace', { altKey: true })
    press('Delete', { altKey: true })
    press('h', { ctrlKey: true })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('makes marked letters bold in every block, as a step of its own', async () => {
    const { mark, press, last } = await open(all(p('One'), p('Two'), p('Three')))
    mark('O', 'T', 2)
    press('b', { ctrlKey: true })
    expect(last()).toBe(all(p('O<strong>ne</strong>'), p('<strong>Two</strong>'), p('<strong>T</strong>hree')))
    await waitFor(() => expect(screen.getByText('Bold on.')).toHaveAttribute('aria-live', 'assertive'))
    press('z', { ctrlKey: true })
    expect(last()).toBe(all(p('One'), p('Two'), p('Three')))
  })

  it('takes one action back at a time', async () => {
    const { go, type, press, last } = await open(p('One'))
    go('One')
    type('ab')
    press('Enter')
    type('cd')
    press('z', { ctrlKey: true })
    expect(last()).toBe(all(p('Oneab'), p('')))
    press('z', { ctrlKey: true })
    expect(last()).toBe(p('Oneab'))
    press('z', { ctrlKey: true })
    expect(last()).toBe(p('One'))
  })

  it('makes a heading of a level, and a plain line again', async () => {
    const { go, press, last } = await open(p('One'))
    go('One')
    press('#', { altKey: true, shiftKey: true, keyCode: 51 })
    expect(last()).toBe('<!-- wp:heading {"level":3} -->\n<h3>One</h3>\n<!-- /wp:heading -->')
    press(')', { altKey: true, shiftKey: true, keyCode: 48 })
    expect(last()).toBe(p('One'))
  })

  it('groups several blocks, and leaves the key to the browser for one', async () => {
    const { go, mark, text, last, onChange } = await open(all(p('One'), p('Two')))
    go('One')
    expect(fireEvent.keyDown(text, { key: 'g', ctrlKey: true })).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
    mark('O', 'T')
    expect(fireEvent.keyDown(text, { key: 'g', ctrlKey: true })).toBe(false)
    expect(last()).toBe(group(p('One'), p('Two')).replace('wp:group', 'wp:group {"layout":{"type":"constrained"}}'))
  })

  it('goes from part to part, and leaves saving to the app', async () => {
    const { text, press } = await open(p('One'))
    expect(fireEvent.keyDown(text, { key: 's', ctrlKey: true })).toBe(true)
    press('P', { altKey: true, shiftKey: true, keyCode: 80 })
    const bar = screen.getByRole('toolbar', { name: 'Text tools' })
    expect(bar).toHaveFocus()
    fireEvent.keyDown(bar, { key: 'N', altKey: true, shiftKey: true, keyCode: 78 })
    expect(screen.getByRole('group', { name: 'Text: page' })).toHaveFocus()
  })

  it('lists all keys', async () => {
    const { press } = await open(p('One'))
    press('H', { altKey: true, shiftKey: true, keyCode: 72 })
    expect(within(screen.getByRole('dialog', { name: 'Keys' })).getByText('Ctrl + Shift + Alt + T')).toBeInTheDocument()
  })

  it('underlines as WordPress saves it, and takes it back', async () => {
    const { go, press, last } = await open(p('One two'))
    go('two', true)
    press('u', { ctrlKey: true })
    expect(last()).toBe(p('One <span style="text-decoration: underline;">two</span>'))
    press('u', { ctrlKey: true })
    expect(last()).toBe(p('One two'))
  })

  it('does not write over a selected block', async () => {
    const { select, type, onChange } = await open(p('One'))
    select('core/paragraph')
    type('x')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('goes to the tools of the block and back', async () => {
    const { go, press, text } = await open(p('One'))
    go('One')
    press('F10', { altKey: true })
    const tools = screen.getByRole('toolbar', { name: 'Tools for this block: Paragraph' })
    // Shift + Tab leads there, too.
    expect(text.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    await waitFor(() => expect(tools).toContainElement(document.activeElement as HTMLElement))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(text).toHaveFocus()
  })
})

describe('words in a line', () => {
  it('makes them bold, and says that they are', async () => {
    const { go, last } = await open(p('One two'))
    go('two', true)
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }))
    expect(last()).toBe(p('One <strong>two</strong>'))
    expect(screen.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('links them to a page of the app', async () => {
    const findLinks = vi.fn(async () => [{ url: '/about', title: 'About us', id: 7, kind: 'Page' }])
    const { go, press, last } = await open(p('One two'), { host: { findLinks } })
    go('two', true)
    press('k', { ctrlKey: true })
    fireEvent.change(await screen.findByRole('combobox', { name: 'Address or search' }), { target: { value: 'about' } })
    fireEvent.click(await screen.findByRole('option', { name: /About us/ }))
    fireEvent.click(screen.getByRole('switch', { name: 'Open in a new tab' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(last()).toBe(p('One <a href="/about" data-type="page" data-id="7" target="_blank" rel="noreferrer noopener">two</a>'))
  })

  it('does not offer a found link that would run something', async () => {
    const findLinks = async () => [{ url: 'javascript:alert(1)', title: 'About nothing' }, { url: '/about', title: 'About us' }]
    const { go, press } = await open(p('One'), { host: { findLinks } })
    go('One', true)
    press('k', { ctrlKey: true })
    fireEvent.change(await screen.findByRole('combobox', { name: 'Address or search' }), { target: { value: 'about' } })
    await screen.findByRole('option', { name: /About us/ })
    expect(screen.queryByRole('option', { name: /About nothing/ })).toBeNull()
  })

  it('does not take a link that leads nowhere', async () => {
    const { go, press, onChange } = await open(p('One'))
    go('One', true)
    press('k', { ctrlKey: true })
    fireEvent.change(await screen.findByRole('textbox', { name: 'Address or search' }), { target: { value: 'javascript:alert(1)' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an address')
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('copy and paste', () => {
  it('copies whole blocks with their markers, and pastes them as they were', async () => {
    const content = all(p('One'), UNKNOWN)
    const { press, clipboard, last, editor } = await open(content)
    press('a', { ctrlKey: true })
    press('a', { ctrlKey: true })
    const copied = clipboard('copy')
    expect(copied['text/html']).toBe(content)
    act(() => { editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize - 2) })
    clipboard('paste', copied)
    expect(last()).toBe(all(p('OneOne'), UNKNOWN, UNKNOWN))
  })

  it('copies and cuts the whole block when there is only a cursor', async () => {
    const { go, clipboard, last, onChange } = await open(all(p('One'), p('Two')))
    go('One')
    expect(clipboard('copy')['text/html']).toBe(p('One'))
    expect(onChange).not.toHaveBeenCalled()
    expect(clipboard('cut')['text/html']).toBe(p('One'))
    expect(last()).toBe(p('Two'))
  })

  it('copies a locked block, but does not cut it', async () => {
    const content = all(p('One', '{"lock":{"move":false,"remove":true}}'), p('Two'))
    const { go, clipboard, onChange } = await open(content)
    go('One')
    expect(clipboard('cut')['text/html']).toBe(p('One', '{"lock":{"move":false,"remove":true}}'))
    expect(onChange).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByText('A lock keeps this block as it is.')).toHaveAttribute('aria-live', 'assertive'))
    expect(screen.getByText('Paragraph copied.')).toHaveAttribute('role', 'status')
  })

  it('makes blocks of a text from elsewhere', async () => {
    const { clipboard, last } = await open('')
    clipboard('paste', { 'text/html': '<h2 style="color:red">Title</h2><p class="x">One <b>two</b><script>1</script></p><div>Loose <font>words</font></div>' })
    expect(last()).toBe(all(h('Title'), p('One <strong>two</strong>'), p('Loose words')))
  })

  it('puts a part of a line into the line, with the tags that it only keeps', async () => {
    const { go, clipboard, last } = await open(all(p('One <span lang="de">zwei</span>'), p('Three')))
    go('zwei', true)
    const copied = clipboard('copy')
    go('Three')
    clipboard('paste', copied)
    expect(last()).toBe(all(p('One <span lang="de">zwei</span>'), p('Three<span lang="de">zwei</span>')))
  })

  it.each([
    ['blocks', { 'text/html': p('hi <img src=x onerror=alert(1)>') }, p('Onehi <img src="x">')],
    ['the code of blocks', { 'text/plain': p('hi <a href="javascript:alert(1)">x</a>') }, p('Onehi <a>x</a>')],
    ['a part of a line', { 'text/html': '<span data-blocks-line>hi <img src=x onerror=alert(1)></span>' }, p('Onehi <img src="x">')],
  ])('takes no scripts from another page that copies %s', async (_, data, expected) => {
    const { go, clipboard, last } = await open(p('One'))
    go('One')
    clipboard('paste', data)
    expect(last()).toBe(expected)
  })

  it('keeps a script that was copied here', async () => {
    const block = '<!-- wp:acme/map --><script>map()</script><!-- /wp:acme/map -->'
    const { go, clipboard, editor, last } = await open(all(p('One'), block))
    act(() => { editor.commands.setNodeSelection(editor.state.doc.firstChild!.nodeSize) })
    const copied = clipboard('copy')
    go('One')
    clipboard('paste', copied)
    expect(last()).toBe(all(p('One'), block, block))
  })

  it('takes only words into code, also from a page that says which nodes it has', async () => {
    const { go, clipboard, last } = await open(code('a'))
    go('a')
    const hidden = JSON.stringify([CLOSED, { block: { name: null, attributes: {}, parts: ['<script>alert(1)</script>'], children: [] } }])
    clipboard('paste', { 'text/html': `<p data-pm-slice='0 0 ${hidden}'>b</p>` })
    expect(last()).toBe(code('ab'))
  })

  it('joins the first and the last pasted line to the halves of a line', async () => {
    const { go, clipboard, last } = await open(p('One two'))
    go('One')
    clipboard('paste', { 'text/plain': all(h('A'), UNKNOWN, h('B')) })
    expect(last()).toBe(all(p('OneA'), UNKNOWN, h('B two')))
  })

  it('puts what is no line between the halves', async () => {
    const { go, clipboard, last } = await open(p('One two'))
    go('One')
    clipboard('paste', { 'text/plain': UNKNOWN })
    expect(last()).toBe(all(p('One'), UNKNOWN, p(' two')))
  })

  it('makes items of pasted lines in a list', async () => {
    const { go, clipboard, last } = await open(list(item('One two'), item('c')))
    go('One')
    clipboard('paste', { 'text/html': '<p>A</p><p>B</p><p>C</p>' })
    expect(last()).toBe(list(item('OneA'), item('B'), item('C two'), item('c')))
  })

  it('links selected words to a pasted address, and an address in a line to itself', async () => {
    const { go, clipboard, last } = await open(p('One two'))
    go('two', true)
    clipboard('paste', { 'text/plain': 'https://example.com/a' })
    expect(last()).toBe(p('One <a href="https://example.com/a">two</a>'))
    go('One')
    clipboard('paste', { 'text/plain': 'https://example.com/?a&b' })
    expect(last()).toBe(p('One<a href="https://example.com/?a&amp;b">https://example.com/?a&amp;b</a> <a href="https://example.com/a">two</a>'))
  })

  /** Pastes an address into an empty text, and gives what answers the question about it. */
  async function pasteAddress(content = '') {
    let end = (_url: string | null): void => undefined
    const blocks = testBlocks().map((block): EditorBlock => (block.type.name !== 'core/image' ? block : {
      ...block,
      fromAddress: () => new Promise((resolve) => { end = (url) => resolve(url === null ? null : block.fromFile!({ url }, 'image')) }),
    }))
    const it_ = await open(content, { blocks, host: { chooseFiles: async () => null, uploadFile: async () => ({ url: '' }) } })
    if (content) {
      it_.go('One')
      it_.press('Enter')
    }
    it_.clipboard('paste', { 'text/plain': 'https://example.com/a' })
    return { ...it_, answer: (url: string | null) => act(async () => {
      end(url)
      await new Promise((resolve) => { setTimeout(resolve) })
    }) }
  }
  const pastedLink = p('<a href="https://example.com/a">https://example.com/a</a>')

  it('makes a block of an address that is alone in its line, and undo gives the link back', async () => {
    const { editor, last, press, answer } = await pasteAddress()
    expect(last()).toBe(pastedLink)
    await answer('/a.png')
    expect(last()).toBe(image('/a.png'))
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    press('z', { ctrlKey: true })
    expect(last()).toBe(pastedLink)
  })

  it('keeps an address as a link when no block takes it, or when somebody has changed the line', async () => {
    const first = await pasteAddress()
    await first.answer(null)
    expect(first.last()).toBe(pastedLink)
    cleanup()
    const { type, last, answer } = await pasteAddress()
    type(' x')
    const changed = last()
    await answer('/a.png')
    expect(last()).toBe(changed)
  })

  it('leaves the cursor of somebody who writes elsewhere until an address is a block', async () => {
    const { go, type, last, answer } = await pasteAddress(p('One'))
    go('One')
    await answer('/a.png')
    type('!')
    expect(last()).toBe(all(p('One!'), image('/a.png')))
  })

  it('reads pasted Markdown', async () => {
    const { clipboard, last } = await open('')
    clipboard('paste', { 'text/plain': '## Title\n\nSome **bold**' })
    expect(last()).toBe(all(h('Title'), p('Some <strong>bold</strong>')))
  })

  it('makes a paragraph of every part of a plain text', async () => {
    const { clipboard, last } = await open('')
    clipboard('paste', { 'text/plain': 'a < b\nc\n\nd' })
    expect(last()).toBe(all(p('a &lt; b<br>c'), p('d')))
  })

  it('uploads a pasted file and adds its block', async () => {
    const uploadFile = vi.fn(async () => ({ url: '/new.png' }))
    const { clipboard, last } = await open('', { host: { uploadFile, chooseFiles: async () => null } })
    clipboard('paste', {}, [new File(['x'], 'new.png', { type: 'image/png' })])
    await waitFor(() => expect(last()).toBe(image('/new.png')))
  })

  /** Pastes a picture, and gives what ends its upload. */
  function upload() {
    let end = (_file: HostFile): void => undefined
    const uploadFile = vi.fn((_file: File, _options: { readonly signal: AbortSignal }) => new Promise<HostFile>((resolve) => { end = resolve }))
    return {
      host: { uploadFile, chooseFiles: async () => null },
      files: [new File(['x'], 'new.png', { type: 'image/png' })],
      uploadFile,
      done: () => act(async () => {
        end({ url: '/new.png' })
        await new Promise((resolve) => { setTimeout(resolve) })
      }),
    }
  }

  it('leaves the cursor of somebody who writes elsewhere during an upload', async () => {
    const { host, files, done } = upload()
    const { go, type, clipboard, last } = await open(all(p('One'), p('Two')), { host })
    go('One')
    clipboard('paste', {}, files)
    go('Two')
    await done()
    type('!')
    expect(last()).toBe(all(p('One'), image('/new.png'), p('Two!')))
  })

  it('does not put a file into another text of the app', async () => {
    const { host, files, done, uploadFile } = upload()
    const { put, clipboard, onChange, editor } = await open(p('One'), { host })
    clipboard('paste', {}, files)
    put(p('Two'))
    expect(uploadFile.mock.calls[0]![1].signal.aborted).toBe(true)
    await done()
    expect(editor.state.doc.textContent).toBe('Two')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('links the words it was asked for, also when a file arrives before them', async () => {
    const { host, files, done } = upload()
    const { go, press, clipboard, last } = await open(all(p('One'), p('Two')), { host })
    go('One')
    clipboard('paste', {}, files)
    go('Two', true)
    press('k', { ctrlKey: true })
    const address = await screen.findByRole('textbox', { name: 'Address or search' })
    await done()
    fireEvent.change(address, { target: { value: 'https://example.com/a' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(last()).toBe(all(p('One'), image('/new.png'), p('<a href="https://example.com/a">Two</a>')))
  })

  it('takes no file after the text was opened as code', async () => {
    const { host, files, done } = upload()
    const { clipboard, onChange } = await open(p('One'), { host })
    clipboard('paste', {}, files)
    fireEvent.click(screen.getByRole('button', { name: 'Edit as code' }))
    await done()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('closes a dialog when the app puts another text in', async () => {
    const { go, press, put } = await open(p('One'))
    go('One', true)
    press('k', { ctrlKey: true })
    await screen.findByRole('textbox', { name: 'Address or search' })
    put(p('Two'))
    expect(screen.queryByRole('textbox', { name: 'Address or search' })).toBeNull()
  })

  it('keeps the list in an empty item', async () => {
    const { editor, clipboard, last } = await open(list(item('', list(item('x')))))
    act(() => { editor.commands.setTextSelection(4) })
    expect(editor.state.selection.$from.parent.content.size).toBe(0)
    clipboard('paste', { 'text/html': '<p>A</p>' })
    expect(last()).toBe(list(item('', list(item('x'))), item('A')))
  })
})

describe('what the menu of a block does', () => {
  /** The keys open the same windows as the menu. */
  const apply = () => { fireEvent.click(screen.getByRole('button', { name: 'Apply' })) }
  const menu = async (name: string) => {
    const button = await screen.findByRole('button', { name: 'More actions' })
    fireEvent.keyDown(button, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name }))
  }

  it('gives a block a name, and takes it away', async () => {
    const { go, press, last } = await open(p('One'))
    go('One')
    press('r', { ctrlKey: true, altKey: true })
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Hero' } })
    apply()
    expect(last()).toBe(p('One', '{"metadata":{"name":"Hero"}}'))
    await waitFor(() => expect(screen.getByText('Name changed to Hero.')).toHaveAttribute('aria-live', 'assertive'))
    press('r', { ctrlKey: true, altKey: true })
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: ' ' } })
    apply()
    expect(last()).toBe(p('One'))
  })

  it('hides a block on some screens or everywhere, and still shows it here', async () => {
    const { go, press, last, text } = await open(p('One'))
    go('One')
    press('H', { ctrlKey: true, shiftKey: true, keyCode: 72 })
    fireEvent.click(screen.getByRole('switch', { name: 'On phones' }))
    apply()
    expect(last()).toBe(p('One', '{"metadata":{"blockVisibility":{"viewport":{"mobile":false}}}}'))
    expect(text.querySelector('[data-hidden-block]')).toHaveTextContent('One')
    press('H', { ctrlKey: true, shiftKey: true, keyCode: 72 })
    fireEvent.click(screen.getByRole('switch', { name: 'Everywhere' }))
    apply()
    expect(last()).toBe(p('One', '{"metadata":{"blockVisibility":false}}'))
  })

  it('locks a block, which then stays', async () => {
    const { go, press, last } = await open(all(p('One'), p('Two')))
    go('Two')
    await menu('Lock')
    fireEvent.click(await screen.findByRole('switch', { name: 'Keep it from being deleted' }))
    apply()
    const locked = all(p('One'), p('Two', '{"lock":{"move":false,"remove":true}}'))
    expect(last()).toBe(locked)
    press('Z', { altKey: true, shiftKey: true, keyCode: 90 })
    expect(last()).toBe(locked)
    await waitFor(() => expect(screen.getByText('A lock keeps this block as it is.')).toBeInTheDocument())
  })

  it('says why a block cannot move', async () => {
    const { go } = await open(all(p('One'), p('Two')))
    go('One')
    const up = screen.getByRole('button', { name: 'Move up' })
    expect(up).toHaveAttribute('aria-disabled', 'true')
    expect(up).toHaveAttribute('title', 'Move up: it is the first block')
    expect(screen.getByRole('button', { name: 'Move down' })).not.toHaveAttribute('aria-disabled')
  })

  it('offers nothing that a part of another block refuses', async () => {
    const blocks = testBlocks().map((block) => (block.type.name === 'core/heading' ? { ...block, isFixed: true } : block))
    const { go, press, clipboard, onChange } = await open(all(p('One'), h('Two')), { blocks })
    go('Two')
    expect(screen.getByRole('button', { name: 'Move up' })).toHaveAttribute('title', 'Move up: the block around it needs it here')
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), { key: 'Enter' })
    for (const name of ['Cut', 'Duplicate', 'Group', 'Delete']) expect(await screen.findByRole('menuitem', { name })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('menuitem', { name: 'Copy' })).not.toHaveAttribute('aria-disabled')
    press('Z', { altKey: true, shiftKey: true, keyCode: 90 })
    clipboard('cut')
    expect(onChange).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByText('Heading stays, because the block around it needs it.')).toHaveAttribute('aria-live', 'assertive'))
  })

  it('takes the look of another block, but nothing else', async () => {
    const copied = p('One', '{"dropCap":true,"backgroundColor":"black","className":"x"}')
    let store = ''
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { store = text }, readText: async () => store } })
    try {
      const { go, press, last } = await open(all(copied, p('Two')))
      go('One')
      await menu('Copy the look')
      await waitFor(() => expect(store).toBe(copied))
      go('Two')
      press('v', { ctrlKey: true, altKey: true })
      await waitFor(() => expect(last()).toBe(all(copied, p('Two', '{"backgroundColor":"black","className":"x"}'))))
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('makes a synced pattern, and a copy of it again', async () => {
    const patterns: HostPattern[] = []
    const savePattern = async ({ title, content, isSynced }: NewPattern) => {
      const pattern = { key: title, title, content, isSynced, id: 7 }
      patterns.push(pattern)
      return pattern
    }
    const { go, last } = await open(all(p('One'), p('Two')), { host: { savePattern, patterns: async () => patterns } })
    go('Two')
    await menu('Keep as a pattern')
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }))
    expect(screen.getByText('Enter a name.')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Mine' } })
    apply()
    await waitFor(() => expect(last()).toBe(all(p('One'), '<!-- wp:block {"ref":7} /-->')))
    fireEvent.click(await screen.findByRole('button', { name: 'Make it a copy of its own' }))
    await waitFor(() => expect(last()).toBe(all(p('One'), p('Two'))))
  })

  it('offers the looks of a block, and keeps its other classes', async () => {
    const blocks = testBlocks().map((block) => (block.type.name === 'core/paragraph' ? { ...block, styles: [{ name: 'big', title: 'Big' }, { name: 'quiet', title: 'Quiet' }] } : block))
    const { go, press, last } = await open(all(p('One', '{"className":"mine is-style-big"}'), h('Two')), { blocks })
    const choose = async (name: string) => {
      fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), { key: 'Enter' })
      expect(within(await screen.findByRole('group', { name: 'Look' })).getAllByRole('menuitemradio', { checked: true })).toHaveLength(1)
      fireEvent.click(screen.getByRole('menuitemradio', { name }))
    }
    go('One')
    await choose('Quiet')
    expect(last()).toBe(all(p('One', '{"className":"mine is-style-quiet"}'), h('Two')))
    await choose('Standard')
    expect(last()).toBe(all(p('One', '{"className":"mine"}'), h('Two')))
    press('z', { ctrlKey: true })
    press('z', { ctrlKey: true })
    expect(last()).toBe(all(p('One', '{"className":"mine is-style-big"}'), h('Two')))
    go('Two')
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), { key: 'Enter' })
    await screen.findByRole('menuitem', { name: 'Copy' })
    expect(screen.queryByRole('group', { name: 'Look' })).not.toBeInTheDocument()
  })

  it('has rows and alignment for several blocks', async () => {
    const blocks = testBlocks().map((block): EditorBlock => (block.type.name === 'core/group'
      ? { ...block, choices: [block.choices[0], { ...block.choices[0], key: 'row', title: 'Row', values: { layout: { type: 'flex' } } }] }
      : block.type.name === 'core/paragraph' ? { ...block, type: { ...block.type, supports: ['textAlign'] } } : block))
    const { mark, last } = await open(all(p('One', '{"style":{"color":{"text":"red"}}}'), p('Two')), { blocks })
    mark('O', 'T')
    fireEvent.keyDown(screen.getByRole('button', { name: 'Text alignment' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Center' }))
    const centered = [p('One', '{"style":{"color":{"text":"red"},"typography":{"textAlign":"center"}}}'), p('Two', '{"style":{"typography":{"textAlign":"center"}}}')]
    expect(last()).toBe(all(...centered))
    fireEvent.click(screen.getByRole('button', { name: 'Row' }))
    expect(last()).toBe(group(...centered).replace('wp:group', 'wp:group {"layout":{"type":"flex"}}'))
  })

  it('repairs a block whose markup does not fit, and shows both versions', async () => {
    const broken = '<!-- wp:paragraph {"dropCap":true} -->\n<div>One <b>two</b></div>\n<!-- /wp:paragraph -->'
    const { last } = await open(all(broken, p('Two')))
    expect(screen.getByText('Block with an error: Paragraph')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    const compare = screen.getByRole('dialog', { name: 'Block with an error: Paragraph' })
    expect(within(compare).getByText((_, element) => element?.localName === 'pre' && element.textContent === broken)).toBeInTheDocument()
    fireEvent.click(within(compare).getByRole('button', { name: 'Repair' }))
    expect(last()).toBe(all(p('One <b>two</b>', '{"dropCap":true}'), p('Two')))
  })
})

describe('between two blocks', () => {
  it('the mouse finds a place for a new one', async () => {
    const { text, last } = await open(all(p('One'), p('Two')))
    text.querySelectorAll<HTMLElement>('[data-block]').forEach((block, index) => {
      block.getBoundingClientRect = () => ({ top: index * 30, bottom: index * 30 + 20 }) as DOMRect
    })
    const button = screen.getByTitle('Add a block between these two')
    fireEvent.mouseMove(text, { clientY: 10 })
    fireEvent.mouseMove(text, { clientY: 25 })
    await waitFor(() => expect(button.style.visibility).toBe(''))
    fireEvent.click(button)
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Add a block between these two' })).getByRole('button', { name: 'All blocks' }))
    fireEvent.click(await screen.findByRole('option', { name: /^Code/ }))
    expect(last()).toBe(all(p('One'), saved.code(''), p('Two')))
  })
})

describe('two brackets', () => {
  it('ask for a page of the app, and become the link', async () => {
    const findLinks = async () => [{ url: '/about', title: 'About us' }]
    const { go, type, last } = await open(p('See '), { host: { findLinks } })
    go('See ')
    type('[[')
    expect(last()).toBe(p('See [['))
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'about' } })
    fireEvent.click(await screen.findByRole('option', { name: /About us/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(last()).toBe(p('See <a href="/about">About us</a>'))
  })
})

describe('two brackets without pages of the app', () => {
  it('stay in the text', async () => {
    const { go, type, last } = await open(p('See '))
    go('See ')
    type('[[')
    expect(last()).toBe(p('See [['))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('dragging', () => {
  it('says why a locked block does not go where it is dropped', async () => {
    const content = all(p('One'), p('Two', '{"lock":{"move":true,"remove":false}}'))
    const { text, editor, select, onChange } = await open(content)
    select('core/paragraph', 1)
    const { view } = editor
    view.dragging = { slice: view.state.selection.content(), move: true }
    vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: 0, inside: -1 })
    const drop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { clientX: 0, clientY: 0, dataTransfer: { files: [], getData: () => '' } })
    act(() => { text.dispatchEvent(drop) })
    await waitFor(() => expect(screen.getByText('A lock keeps this block as it is.')).toHaveAttribute('aria-live', 'assertive'))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('moves the block that the browser drags, also when another one is selected', async () => {
    const { text, editor, select, last } = await open(all(p('One'), UNKNOWN, p('Two')))
    select('core/paragraph', 1)
    const { view } = editor
    const node = NodeSelection.create(view.state.doc, view.state.doc.firstChild!.nodeSize)
    view.dragging = Object.assign({ slice: node.content(), move: true }, { node })
    vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: 0, inside: -1 })
    const drop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { clientX: 0, clientY: 0, dataTransfer: { files: [], getData: () => '' } })
    act(() => { text.dispatchEvent(drop) })
    expect(last()).toBe(all(UNKNOWN, p('One'), p('Two')))
  })
})

describe('a field that is a link as a whole', () => {
  const blocks = testBlocks().map((block): EditorBlock => (block.type.name === 'core/heading' ? { ...block, fields: { content: { title: 'Heading', noLinks: true } } } : block))

  it('has formatting, but no link in it', async () => {
    const { go, press, last } = await open(h('One two'), { blocks })
    go('two', true)
    expect(screen.queryByRole('button', { name: 'Link' })).toBeNull()
    press('k', { ctrlKey: true })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }))
    expect(last()).toBe(h('One <strong>two</strong>'))
  })

  it('takes a pasted address in the place of the selected words', async () => {
    const { go, clipboard, last } = await open(h('One two'), { blocks })
    go('two', true)
    clipboard('paste', { 'text/plain': 'https://example.com/a' })
    expect(last()).toBe(h('One https://example.com/a'))
  })
})

describe('a new block', () => {
  it('starts with the text of its choice', async () => {
    const blocks = testBlocks().map((block): EditorBlock => (block.type.name === 'core/heading' ? { ...block, choices: [{ ...block.choices[0], fields: { content: 'Search' } }] } : block))
    const { go, type, press, last } = await open(p('One'), { blocks })
    go('One')
    press('Enter')
    type('/heading')
    await screen.findAllByRole('option')
    press('Enter')
    expect(last()).toBe(all(p('One'), h('Search')))
  })
})

describe('a block with nodes of its own', () => {
  it('has formatting and links in its cells, and the shared settings', async () => {
    const { text, go, last } = await open(row(['One', 'two'], '{"backgroundColor":"black"}'))
    expect(text.querySelector('[data-block="core/row"]')).toHaveClass('has-background')
    go('two', true)
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }))
    expect(last()).toBe(row(['One', '<strong>two</strong>'], '{"backgroundColor":"black"}'))
    expect(screen.getByRole('button', { name: 'Link' })).toBeInTheDocument()
  })

  it('takes pasted words into a cell, and not below it', async () => {
    const { go, clipboard, last } = await open(row(['One', 'two']))
    go('One')
    clipboard('paste', { 'text/html': '<p>A</p><p>B</p>' })
    expect(last()).toBe(row(['OneA<br>B', 'two']))
    go('two')
    clipboard('paste', { 'text/plain': '!' })
    expect(last()).toBe(row(['OneA<br>B', 'two!']))
  })
})

describe('the views around the text', () => {
  it('changes a setting of the selected block as one step', async () => {
    const { go, last, press } = await open(p('One'), { presets: { colors: [{ slug: 'red', name: 'Red', value: 'red' }] } })
    go('One')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(within(screen.getByRole('group', { name: 'Text color' })).getByRole('button', { name: 'Red' }))
    expect(last()).toBe(p('One', '{"textColor":"red"}'))
    press('z', { ctrlKey: true })
    expect(last()).toBe(p('One'))
  })

  it.each([
    [undefined, ['Minimum width', 'Minimum height'], ['Width', 'Aspect ratio']],
    [['width', 'aspectRatio'] as const, ['Width', 'Aspect ratio'], ['Minimum width', 'Minimum height']],
  ])('offers the sizes that a type has: %s', async (sizes, offered, others) => {
    const { go, last } = await open(p('One'), {
      blocks: testBlocks().map((block) => (block.type.name === 'core/paragraph' ? { ...block, type: { ...block.type, supports: ['dimensions'], ...(sizes && { sizes }) } } : block)),
    })
    go('One')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    for (const name of others) expect(screen.queryByLabelText(name)).toBeNull()
    const [first] = offered.map((name) => screen.getByLabelText(name))
    fireEvent.change(first!, { target: { value: '50%' } })
    fireEvent.blur(first!)
    expect(last()).toBe(p('One', `{"style":{"dimensions":{"${sizes ? 'width' : 'minWidth'}":"50%"}}}`))
  })

  it('saves every letter of a setting, and takes them back together', async () => {
    const { go, last } = await open(p('One'))
    go('One')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const field = screen.getByLabelText('Anchor')
    fireEvent.change(field, { target: { value: 'a' } })
    expect(last()).toBe(p('One', '{"anchor":"a"}'))
    fireEvent.change(field, { target: { value: 'a ' } })
    fireEvent.change(field, { target: { value: 'a b' } })
    // It is saved without the space, but nobody who types sees their words change.
    expect(last()).toBe(p('One', '{"anchor":"a-b"}'))
    expect(field).toHaveValue('a b')
    fireEvent.keyDown(field, { key: 'z', ctrlKey: true })
    expect(last()).toBe(p('One'))
    expect(field).toHaveValue('')
    fireEvent.change(field, { target: { value: 'c d' } })
    fireEvent.blur(field)
    expect(field).toHaveValue('c-d')
  })

  it('keeps the frame of a selected block when a setting of it changes', async () => {
    const { text, select } = await open(p('One'), { presets: { colors: [{ slug: 'red', name: 'Red', value: 'red' }] } })
    select('core/paragraph')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(within(screen.getByRole('group', { name: 'Text color' })).getByRole('button', { name: 'Red' }))
    const block = text.querySelector<HTMLElement>('[data-block="core/paragraph"]')!
    expect(block.style.color).toBe('var(--wp--preset--color--red)')
    expect(block).toHaveClass('ProseMirror-selectednode')
  })

  it('makes no script or frame of a name in the content', async () => {
    const { text } = await open(p('One'), { blocks: testBlocks().map((block) => (block.type.name === 'core/paragraph' ? { ...block, element: () => 'script' } : block)) })
    expect(text.querySelector('[data-block="core/paragraph"]')!.localName).toBe('div')
  })

  it('lists the blocks inside each other, and selects one', async () => {
    const { editor } = await open(all(list(item('a')), p('One')))
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }))
    const overview = screen.getByRole('treegrid', { name: 'Overview' })
    fireEvent.click(within(overview).getByRole('row', { name: 'List item, 1 of 1, level 2' }))
    expect((editor.state.selection as NodeSelection).node.textContent).toBe('a')
  })

  it('goes through the overview without another selection, and changes blocks from there', async () => {
    const { go, press, last, text } = await open(all(list(item('a')), p('One'), p('Two')))
    go('One')
    press('O', { altKey: true, shiftKey: true, keyCode: 79 })
    const row = (name: string) => screen.getByRole('row', { name })
    const key = (name: string, more: object = {}) => fireEvent.keyDown(document.activeElement!, { key: name, ...more })
    expect(row('Paragraph, 2 of 3, level 1')).toHaveFocus()
    key('ArrowUp')
    expect(row('List, 1 of 3, level 1')).toHaveFocus()
    expect(row('Paragraph, 2 of 3, level 1')).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('row', { name: /^List item/ })).toBeNull()
    key('ArrowRight')
    key('ArrowRight')
    expect(row('List item, 1 of 1, level 2')).toHaveFocus()
    key('ArrowLeft')
    key('ArrowLeft')
    expect(row('List, 1 of 3, level 1')).toHaveAttribute('aria-expanded', 'false')
    key('End')
    key('T', { ctrlKey: true, altKey: true, shiftKey: true, keyCode: 84 })
    expect(last()).toBe(all(list(item('a')), p('Two'), p('One')))
    expect(row('Paragraph, 2 of 3, level 1')).toHaveFocus()
    key('ArrowDown', { shiftKey: true })
    expect(screen.getAllByRole('row', { selected: true })).toHaveLength(2)
    key('Delete')
    expect(last()).toBe(list(item('a')))
    expect(row('List, 1 of 1, level 1')).toHaveFocus()
    key('Enter')
    expect(text).toHaveFocus()
  })

  it('shows the headings and the length of the text', async () => {
    const { text } = await open(all(h('First one'), group(h('Second')), p('Two words')))
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }))
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Outline' }), { button: 0 })
    expect(await screen.findByText(/^5 words/)).toHaveTextContent('1 minute to read')
    fireEvent.click(screen.getByRole('button', { name: /Second/ }))
    expect(text).toHaveFocus()
  })

  it('shows and leaves the code with the same key', async () => {
    const { press, text } = await open(p('One'))
    press('M', { ctrlKey: true, altKey: true, shiftKey: true, keyCode: 77 })
    const field = screen.getByRole('textbox', { name: 'Text: Code' })
    await waitFor(() => expect(screen.getByText('Code shown.')).toHaveAttribute('aria-live', 'assertive'))
    fireEvent.keyDown(field, { key: 'M', ctrlKey: true, altKey: true, shiftKey: true, keyCode: 77 })
    await waitFor(() => expect(text).toHaveFocus())
  })

  it('edits the whole text as code, and undo brings back what was there', async () => {
    const { last, press } = await open(p('One'))
    fireEvent.click(screen.getByRole('button', { name: 'Edit as code' }))
    const code = screen.getByRole('textbox', { name: 'Text: Code' })
    expect(code).toHaveValue(p('One'))
    fireEvent.change(code, { target: { value: `${p('Two')}\n\n\n${UNKNOWN}` } })
    expect(last()).toBe(`${p('Two')}\n\n\n${UNKNOWN}`)
    fireEvent.click(screen.getByRole('button', { name: 'Back to the visual editor' }))
    expect(screen.getByRole('textbox', { name: 'Text' })).toHaveTextContent('Two')
    expect(last()).toBe(`${p('Two')}\n\n\n${UNKNOWN}`)
    press('z', { ctrlKey: true })
    expect(last()).toBe(p('One'))
  })

  it('draws a block with a view, and its setting from there', async () => {
    const { last } = await open(image('/a.png', 'Words'))
    fireEvent.click(await screen.findByRole('button', { name: 'Another picture' }))
    expect(last()).toBe(image('/other.png', 'Words'))
  })

  it.each(['ltr', 'rtl'] as const)('has no problem that a tool can find: %s', async (dir) => {
    const { container, go } = await open(all(h('Title'), p('One'), list(item('a')), group(), UNKNOWN, image('/a.png')), { dir })
    go('One')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(await axe(container)).toHaveNoViolations()
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    expect(await axe(container)).toHaveNoViolations()
  })
})
