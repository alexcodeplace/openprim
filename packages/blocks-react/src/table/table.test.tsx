// @vitest-environment jsdom
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { readBlocks, writeBlocks } from '@openprim/blocks'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { BlockDocument } from '../document/block-document'
import { repaired } from '../editing/repair'
import { BlockEditor } from '../editor/BlockEditor'
import { textBlocks } from '../text'
import type { BlockEditorProps } from '../types'
import { tableBlocks } from './index'

const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const all = (...blocks: string[]) => blocks.join('\n\n')
const p = (text: string) => wrap('paragraph', '', `<p>${text}</p>`)
const row = (...cells: string[]) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`
const body = (...rows: string[]) => `<tbody>${rows.join('')}</tbody>`
const table = (inside: string, caption = '') => wrap('table', '', `<figure class="wp-block-table"><table class="has-fixed-layout">${inside}</table>${caption && `<figcaption class="wp-element-caption">${caption}</figcaption>`}</figure>`)
const ABCD = table(body(row('a', 'b'), row('c', 'd')))
const button = (text: string, link = '') => wrap('button', '', `<div class="wp-block-button"><a class="wp-block-button__link wp-element-button"${link}>${text}</a></div>`)
const buttons = (...inside: string[]) => wrap('buttons', '', `<div class="wp-block-buttons">${all(...inside)}</div>`)
const TWO = buttons(button('A', ' href="/a"'), button('B', ' href="/b"'))

async function open(content: string, props: Partial<BlockEditorProps> = {}) {
  const onChange = vi.fn<(content: string) => void>()
  const blocks = [...textBlocks(), ...tableBlocks()]
  function Field() {
    const [value, setValue] = useState(content)
    return (
      <BlockEditor
        aria-label="Text"
        blocks={blocks}
        {...props}
        value={value}
        onValueChange={(changed) => {
          onChange(changed)
          setValue(changed)
        }}
      />
    )
  }
  const { container } = render(<Field />)
  const text = await screen.findByRole('textbox', { name: 'Text' })
  const { editor } = text as HTMLElement & { editor: Editor }
  act(() => editor.view.focus())
  fireEvent.focusIn(text)
  /** Puts the cursor before or behind these words. */
  const go = (words: string, side: 'before' | 'behind' = 'behind') => act(() => {
    let found = -1
    editor.state.doc.descendants((node, position) => {
      const index = node.isText ? node.text!.indexOf(words) : -1
      if (found < 0 && index >= 0) found = position + index
    })
    if (found < 0) throw new Error(`Not in the text: ${words}`)
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, found + (side === 'behind' ? words.length : 0))))
  })
  const press = (key: string, more: object = {}) => fireEvent.keyDown(text, { key, ...more })
  const type = (words: string) => {
    for (const letter of words) act(() => {
      const { view, state } = editor
      const { from, to } = state.selection
      if (!view.someProp('handleTextInput', (use) => use(view, from, to, letter, () => state.tr.insertText(letter, from, to)))) view.dispatch(state.tr.insertText(letter, from, to))
    })
  }
  const clipboard = (kind: 'copy' | 'cut' | 'paste', data: Record<string, string> = {}) => {
    const store = { ...data }
    const event = new Event(kind, { bubbles: true, cancelable: true })
    Object.assign(event, { clipboardData: { files: [], getData: (name: string) => store[name] ?? '', setData: (name: string, value: string) => { store[name] = value }, clearData: () => undefined } })
    act(() => { text.dispatchEvent(event) })
    return store
  }
  /** Chooses something in a menu of the toolbar. It is away while somebody writes, and comes back when the mouse moves. */
  const choose = async (menu: string | RegExp, item: string) => {
    fireEvent.pointerMove(text)
    fireEvent.keyDown(screen.getByRole('button', { name: menu }), { key: 'Enter' })
    fireEvent.click(await within(await screen.findByRole('menu')).findByText(item))
  }
  return { onChange, text, editor, go, press, type, clipboard, choose, container, last: () => onChange.mock.lastCall?.[0] }
}

describe('the blocks', () => {
  it('open everything they write, without a change', async () => {
    const { text, onChange } = await open(all(
      ABCD,
      table(`<thead><tr><th>x</th><th>y</th></tr></thead>${body(row('a', 'b'))}<tfoot>${row('', 'z')}</tfoot>`, 'Cap'),
      table('<tbody><tr><td rowspan="2">a</td><td class="has-text-align-right" data-align="right">b</td></tr><tr><td>c</td></tr></tbody>'),
      table(body(row('a', 'b', 'c'), row('d'))),
      '<!-- wp:table /-->',
      TWO,
    ))
    expect(text.querySelector('[data-closed]')).toBeNull()
    expect(text.querySelectorAll('table')).toHaveLength(4)
    expect(text.querySelectorAll('[data-block="core/button"]')).toHaveLength(2)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('are in the list of blocks, and a single button only between others', async () => {
    const { type, press, last } = await open('')
    // The list of the button has all of them. Behind "/" there are only the first few until somebody types.
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    const titles = screen.getAllByRole('option').map((option) => option.textContent ?? '')
    expect(titles.some((title) => title.startsWith('Table'))).toBe(true)
    expect(titles.some((title) => title.startsWith('Buttons'))).toBe(true)
    expect(titles.some((title) => title.startsWith('Outlined button'))).toBe(false)
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Search blocks' }), { key: 'Escape' })
    type('/table')
    press('Enter')
    expect(last()).toBe('<!-- wp:table /-->')
  })

  it('start with a question for the size of a table', async () => {
    const { text, type, press, last } = await open('<!-- wp:table /-->')
    const rows = await screen.findByRole('spinbutton', { name: 'Rows' })
    expect(text.querySelector('table')).toBeNull()
    fireEvent.change(rows, { target: { value: '3' } })
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Columns' }), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add table' }))
    expect(last()).toBe(table(body(row(''), row(''), row(''))))
    type('x')
    expect(last()).toBe(table(body(row('x'), row(''), row(''))))
    await waitFor(() => expect(screen.queryByRole('spinbutton')).toBeNull())
    press('z', { ctrlKey: true })
    press('z', { ctrlKey: true })
    expect(last()).toBe('<!-- wp:table /-->')
    expect(await screen.findByRole('spinbutton', { name: 'Rows' })).toBeInTheDocument()
  })

  it.each(['', '0', '1.5', '201'])('do not take "%s" as a number of rows', async (value) => {
    const { onChange } = await open('<!-- wp:table /-->')
    const rows = await screen.findByRole('spinbutton', { name: 'Rows' })
    fireEvent.change(rows, { target: { value } })
    fireEvent.keyDown(rows, { key: 'Enter' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a number from 1 to 200.')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('let the keys into the fields for the size and out again', async () => {
    const { editor, press } = await open('<!-- wp:table /-->')
    const rows = await screen.findByRole('spinbutton', { name: 'Rows' })
    act(() => editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0))))
    press('ArrowDown')
    expect(rows).toHaveFocus()
    fireEvent.keyDown(rows, { key: 'Escape' })
    expect(editor.view.hasFocus()).toBe(true)
    expect(editor.state.selection).toMatchObject({ from: 0 })
  })

  it('have words of the app', async () => {
    const { type } = await open('', { blocks: [...textBlocks(), ...tableBlocks({ table: 'Tabelle', tableHint: 'Zeilen und Spalten' })] })
    type('/Tabelle')
    expect(await screen.findByRole('option')).toHaveTextContent('TabelleZeilen und Spalten')
  })

  it('go into a text that opens', async () => {
    const { go, choose, last } = await open(ABCD)
    go('a')
    await choose(/turn into another block$/, 'Text that opens')
    expect(last()).toBe(wrap('details', '', `<details class="wp-block-details"><summary></summary>${ABCD}</details>`))
  })

  it('have no problem that a tool can find', async () => {
    const { container, go } = await open(all(table(`<thead><tr><th>x</th><th>y</th></tr></thead>${body(row('a', 'b'))}`, 'Cap'), '<!-- wp:table /-->', TWO))
    await screen.findByRole('spinbutton', { name: 'Rows' })
    go('a')
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('writing in a table', () => {
  it('changes only that cell, and lets short rows be short until somebody writes behind their end', async () => {
    const { go, press, type, last } = await open(table(body(row('a&nbsp;x', 'b', 'c'), row('d')), 'Cap&nbsp;1'))
    go('d')
    type('!')
    expect(last()).toBe(table(body(row('a&nbsp;x', 'b', 'c'), row('d!')), 'Cap&nbsp;1'))
    press('Tab')
    type('e')
    expect(last()).toBe(table(body(row('a&nbsp;x', 'b', 'c'), row('d!', 'e')), 'Cap&nbsp;1'))
  })

  it('keeps what a joined cell says of itself, also when it reaches out of the table, until the table is another one', async () => {
    const { go, type, choose, last } = await open(table('<tbody><tr><td colspan="100">a</td></tr><tr><td rowspan="9">b</td><td colspan="1">c</td></tr></tbody>'))
    go('c')
    type('!')
    expect(last()).toBe(table('<tbody><tr><td colspan="100">a</td></tr><tr><td rowspan="9">b</td><td colspan="1">c!</td></tr></tbody>'))
    await choose('Rows and columns', 'Add row below')
    expect(last()).toBe(table(`<tbody><tr><td colspan="2">a</td></tr>${row('b', 'c!')}${row('', '')}</tbody>`))
  })

  it('is not possible in a table that is too large, which stays as it is', async () => {
    const { text, onChange } = await open(table(body(`<tr>${'<td colspan="1000">a</td>'.repeat(101)}</tr>`)))
    expect(text.querySelector('[data-closed]')).not.toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('makes a new line at Enter, and never joins cells', async () => {
    const { go, press, type, last, onChange } = await open(ABCD)
    go('b', 'before')
    press('Backspace')
    go('b')
    press('Delete')
    expect(onChange).not.toHaveBeenCalled()
    press('Enter')
    type('x')
    expect(last()).toBe(table(body(row('a', 'b<br>x'), row('c', 'd'))))
  })

  it('goes from cell to cell with Tab, and adds a row at the end', async () => {
    const { go, press, type, last, onChange } = await open(ABCD)
    go('b')
    press('Tab')
    type('1')
    expect(last()).toBe(table(body(row('a', 'b'), row('1', 'd'))))
    press('Tab', { shiftKey: true })
    type('2')
    expect(last()).toBe(table(body(row('a', '2'), row('1', 'd'))))
    go('d')
    onChange.mockClear()
    press('Tab')
    type('3')
    expect(last()).toBe(table(body(row('a', '2'), row('1', 'd'), row('3', ''))))
  })

  it('goes from cell to cell with the arrows', async () => {
    const { editor, go, press, type, last } = await open(ABCD)
    go('b')
    press('ArrowRight')
    type('1')
    expect(last()).toBe(table(body(row('a', 'b'), row('1c', 'd'))))
    vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(true)
    press('ArrowUp')
    type('2')
    expect(last()).toBe(table(body(row('a2', 'b'), row('1c', 'd'))))
    press('ArrowDown')
    type('3')
    expect(last()).toBe(table(body(row('a2', 'b'), row('31c', 'd'))))
    go('a2')
    press('ArrowUp')
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    press('ArrowDown')
    type('4')
    expect(last()).toBe(table(body(row('4a2', 'b'), row('31c', 'd'))))
  })

  it('selects cells with Shift and empties them, as one step', async () => {
    const { text, go, press, type, last } = await open(ABCD)
    go('a')
    press('ArrowRight', { shiftKey: true })
    expect(text.querySelectorAll('.selectedCell')).toHaveLength(2)
    press('Delete')
    expect(last()).toBe(table(body(row('', ''), row('c', 'd'))))
    go('c')
    type('!')
    press('z', { ctrlKey: true })
    expect(last()).toBe(table(body(row('', ''), row('c', 'd'))))
    press('z', { ctrlKey: true })
    expect(last()).toBe(ABCD)
  })

  it.each([
    ['Enter', all(p('O'), table(body(row('', 'b'), row('c', 'd'))))],
    ['ArrowRight', undefined],
  ])('leaves words that are marked from a line into a cell to the editor: %s', async (key, expected) => {
    const { editor, go, press, last } = await open(all(p('One'), ABCD))
    go('a')
    const { to } = editor.state.selection
    act(() => editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 3, to))))
    press(key, { shiftKey: key !== 'Enter' })
    expect(last()).toBe(expected)
  })

  it('has a caption', async () => {
    const { go, press, type, last } = await open(table(body(row('a', 'b')), 'Cap'))
    go('Cap')
    type('!')
    expect(last()).toBe(table(body(row('a', 'b')), 'Cap!'))
    press('Enter')
    type('Next')
    expect(last()).toBe(all(table(body(row('a', 'b')), 'Cap!'), p('Next')))
  })
})

describe('copy and paste in a table', () => {
  it('copies cells, and pastes them with the column that is missing', async () => {
    const { go, press, clipboard, last } = await open(ABCD)
    go('a')
    press('ArrowRight', { shiftKey: true })
    const copied = clipboard('cut')
    expect(copied).toEqual({ 'text/html': table(body(row('a', 'b'))), 'text/plain': 'a\tb' })
    expect(last()).toBe(table(body(row('', ''), row('c', 'd'))))
    go('d')
    clipboard('paste', copied)
    expect(last()).toBe(table(body(row('', '', ''), row('c', 'a', 'b'))))
  })

  it('takes no scripts from the cells of another page', async () => {
    const { go, clipboard, last } = await open(ABCD)
    go('a')
    clipboard('paste', { 'text/html': table(body(row('<img src="x" onerror="alert(1)">', '2'))) })
    expect(last()).toBe(table(body(row('<img src="x">', '2'), row('c', 'd'))))
  })

  it('puts pasted rows above the footer', async () => {
    const { go, clipboard, last } = await open(table(`${body(row('a', 'b'))}<tfoot>${row('y', 'z')}</tfoot>`))
    go('a')
    clipboard('paste', { 'text/html': '<table><tr><td>1</td></tr><tr><td><b>2</b></td></tr></table>' })
    expect(last()).toBe(table(`${body(row('1', 'b'), row('<strong>2</strong>', ''))}<tfoot>${row('y', 'z')}</tfoot>`))
  })

  it('puts everything that belongs into a joined cell there', async () => {
    const { go, clipboard, last } = await open(table(`<tbody><tr><td colspan="2">a</td></tr>${row('b', 'c')}</tbody>`))
    go('a')
    clipboard('paste', { 'text/html': '<table><tr><td>1</td><td>2</td></tr></table>' })
    expect(last()).toBe(table(`<tbody><tr><td colspan="2">1<br>2</td></tr>${row('b', 'c')}</tbody>`))
  })

  it('puts words with tabs between them into the cells', async () => {
    const { go, clipboard, last } = await open(ABCD)
    go('a')
    clipboard('paste', { 'text/plain': '1\t2 <b>' })
    expect(last()).toBe(table(body(row('1', '2 &lt;b&gt;'), row('c', 'd'))))
  })

  it.each([
    ['lines with tabs between their words', 'a\tb & c\r\n1\t\r\n', table(body(row('a', 'b &amp; c'), row('1', '')))],
    ['a cell with line breaks and quotes', 'a\t"x\n""y"""\n1\t"2" or 3', table(body(row('a', 'x<br>"y"'), row('1', '"2" or 3')))],
    ['no lines that only start with a tab', '\tone\n\ttwo', p('one<br> two')],
    ['no lines with different numbers of tabs', 'a\tb\nc', p('a b<br>c')],
    ['no single line', 'a\tb', p('a b')],
  ])('makes a table of words: %s', async (_, text, expected) => {
    const { clipboard, last } = await open('')
    clipboard('paste', { 'text/plain': text })
    expect(last()).toBe(expected)
  })

  it('puts words with tabs into a caption as words', async () => {
    const { go, clipboard, last } = await open(table(body(row('a', 'b')), 'Cap'))
    go('Cap')
    clipboard('paste', { 'text/plain': '1\t2\n3\t4' })
    expect(last()).toBe(table(body(row('a', 'b')), 'Cap1 2<br>3 4'))
  })

  it('makes no table of one that is too large', async () => {
    const { clipboard, last } = await open('')
    clipboard('paste', { 'text/html': `<table><tr>${'<td colspan="1000">x</td>'.repeat(101)}</tr></table>` })
    expect(last()).toContain('x')
    expect(last()).not.toContain('table')
  })

  it('takes only the words of everything else', async () => {
    const { go, clipboard, last } = await open(ABCD)
    go('a')
    clipboard('paste', { 'text/html': '<p>x</p><p>y</p>' })
    expect(last()).toBe(table(body(row('ax<br>y', 'b'), row('c', 'd'))))
  })

  it.each([
    [
      'a spreadsheet',
      '<html><body><table>\n<!--StartFragment-->\n <col width=64><tr height=20><td class=x style="color:red">a</td><td>b</td></tr><tr><td>1</td><td>&nbsp;</td></tr>\n<!--EndFragment-->\n</table></body></html>',
      table(body(row('a', 'b'), row('1', ''))),
    ],
    [
      'a page',
      '<div><table><caption>Cap</caption><tr><th>x</th><th>y</th></tr><tr><td><p>a</p><p>b</p></td><td><ul><li>c</li></ul></td></tr></table></div>',
      table(`<thead><tr><th>x</th><th>y</th></tr></thead>${body(row('a<br>b', 'c'))}`, 'Cap'),
    ],
    ['joined cells', '<table><tr><td colspan="2">a</td></tr><tr><td>b</td><td>c</td></tr></table>', table(`<tbody><tr><td colspan="2">a</td></tr>${row('b', 'c')}</tbody>`)],
    ['a cell that reaches out of its table', '<table><tr><td colspan="100000" onclick="alert(1)">a</td></tr><tr><td>b</td><td>c<script>alert(1)</script></td></tr></table>', table(`<tbody><tr><td colspan="2">a</td></tr>${row('b', 'c')}</tbody>`)],
    ['a single cell', '<table><tr><td>One</td></tr></table>', p('One')],
  ])('reads %s', async (_, html, expected) => {
    const { clipboard, last } = await open('')
    clipboard('paste', { 'text/html': html })
    expect(last()).toBe(expected)
  })
})

describe('rows and columns', () => {
  const MENU = 'Rows and columns'

  it.each([
    ['Add row above', table(body(row('a', 'b'), row('', ''), row('c', 'd')))],
    ['Add row below', table(body(row('a', 'b'), row('c', 'd'), row('', '')))],
    ['Move row up', table(body(row('c', 'd'), row('a', 'b')))],
    ['Delete row', table(body(row('a', 'b')))],
    ['Add column before', table(body(row('', 'a', 'b'), row('', 'c', 'd')))],
    ['Add column after', table(body(row('a', '', 'b'), row('c', '', 'd')))],
    ['Move column forward', table(body(row('b', 'a'), row('d', 'c')))],
    ['Delete column', table(body(row('b'), row('d')))],
  ])('%s', async (item, expected) => {
    const { go, press, choose, last } = await open(ABCD)
    go('c')
    await choose(MENU, item)
    expect(last()).toBe(expected)
    press('z', { ctrlKey: true })
    expect(last()).toBe(ABCD)
  })

  it('move with everything their cells say of themselves', async () => {
    const line = (title: string, text: string) => `<tr><th scope="row">${title}</th><td>${text}</td></tr>`
    const { go, press, choose, last } = await open(table(body(row('x', 'y'), line('a', 'b'))))
    go('b')
    await choose(MENU, 'Move row up')
    expect(last()).toBe(table(body(line('a', 'b'), row('x', 'y'))))
    press('z', { ctrlKey: true })
    go('b')
    await choose(MENU, 'Move column back')
    expect(last()).toBe(table(body(row('y', 'x'), '<tr><td>b</td><th scope="row">a</th></tr>')))
  })

  it('move together when a cell joins them', async () => {
    const joined = `<tr><td rowspan="2">a</td><td>b</td></tr>${row('c')}`
    const { go, choose, last } = await open(table(body(row('x', 'y'), joined)))
    go('b')
    await choose(MENU, 'Move row up')
    expect(last()).toBe(table(body(joined, row('x', 'y'))))
    await choose(MENU, 'Move row down')
    expect(last()).toBe(table(body(row('x', 'y'), joined)))
  })

  it('stay in their part of the table', async () => {
    const { go } = await open(table(`<thead><tr><th>x</th></tr></thead>${body(row('a'), row('b'))}`))
    go('a')
    fireEvent.keyDown(screen.getByRole('button', { name: MENU }), { key: 'Enter' })
    expect(await screen.findByRole('menuitem', { name: 'Move row up' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('menuitem', { name: 'Move row down' })).not.toHaveAttribute('aria-disabled')
  })

  it('make a joined cell longer', async () => {
    const joined = table(`<tbody><tr><td rowspan="2">a</td><td>b</td></tr>${row('c')}</tbody>`)
    const { go, choose, last } = await open(joined)
    go('b')
    await choose(MENU, 'Add row below')
    expect(last()).toBe(table(`<tbody><tr><td rowspan="3">a</td><td>b</td></tr>${row('')}${row('c')}</tbody>`))
  })

  it('make a joined cell wider', async () => {
    const { go, choose, last } = await open(table(`<tbody><tr><td colspan="2">a</td></tr>${row('b', 'c')}</tbody>`))
    go('b')
    await choose(MENU, 'Add column after')
    expect(last()).toBe(table(`<tbody><tr><td colspan="3">a</td></tr>${row('b', '', 'c')}</tbody>`))
  })

  it('take the table with them when the last one goes', async () => {
    const { go, choose, last } = await open(all(table(body(row('a', 'b'))), p('x')))
    go('a')
    await choose(MENU, 'Delete row')
    expect(last()).toBe(p('x'))
  })

  it('align the words of a column in every row, and in a new one', async () => {
    const { go, press, choose, last } = await open(ABCD)
    const right = (text: string) => `<td class="has-text-align-right" data-align="right">${text}</td>`
    go('b')
    await choose('Text in this column', 'Right')
    expect(last()).toBe(table(`<tbody><tr><td>a</td>${right('b')}</tr><tr><td>c</td>${right('d')}</tr></tbody>`))
    go('d')
    press('Tab')
    expect(last()).toBe(table(`<tbody><tr><td>a</td>${right('b')}</tr><tr><td>c</td>${right('d')}</tr><tr><td></td>${right('')}</tr></tbody>`))
  })

  it('get a header and a footer in the settings', async () => {
    const { go, last } = await open(ABCD)
    go('a')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Header row' }))
    expect(last()).toBe(table(`<thead><tr><th></th><th></th></tr></thead>${body(row('a', 'b'), row('c', 'd'))}`))
    fireEvent.click(screen.getByRole('switch', { name: 'Footer row' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Header row' }))
    expect(last()).toBe(table(`${body(row('a', 'b'), row('c', 'd'))}<tfoot>${row('', '')}</tfoot>`))
    fireEvent.click(screen.getByRole('switch', { name: /^Columns of the same width/ }))
    expect(last()).toContain('<!-- wp:table {"hasFixedLayout":false} -->\n<figure class="wp-block-table"><table><tbody>')
  })
})

describe('buttons', () => {
  it('get a new one at Enter, and are never joined', async () => {
    const { editor, go, press, type, last, onChange } = await open(TWO)
    go('B', 'before')
    press('Backspace')
    go('A')
    press('Delete')
    expect(onChange).not.toHaveBeenCalled()
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    go('A')
    press('Enter')
    type('x')
    expect(last()).toBe(buttons(button('A', ' href="/a"'), button('x'), button('B', ' href="/b"')))
  })

  it('lead only to pages, mails and phones', async () => {
    const { go, last, onChange } = await open(TWO)
    go('A')
    fireEvent.click(screen.getByRole('button', { name: 'Address of the button' }))
    const dialog = within(await screen.findByRole('dialog'))
    const field = dialog.getByRole('textbox', { name: 'Address or search' })
    expect(field).toHaveValue('/a')
    for (const address of ['javascript:alert(1)', 'ftp://example.com']) {
      fireEvent.change(field, { target: { value: address } })
      fireEvent.click(dialog.getByRole('button', { name: 'Apply' }))
      expect(field).toBeInvalid()
    }
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: 'example.com/a' } })
    fireEvent.click(dialog.getByRole('switch', { name: 'Open in a new tab' }))
    fireEvent.click(dialog.getByRole('button', { name: 'Apply' }))
    expect(last()).toBe(buttons(button('A', ' href="https://example.com/a" target="_blank" rel="noreferrer noopener"'), button('B', ' href="/b"')))
  })

  it('stay closed with an address that runs something, and keep it', async () => {
    const { text, go, type, last } = await open(buttons(button('A', ' href="javascript:alert(1)"'), button('B')))
    expect(text.querySelectorAll('[data-closed]')).toHaveLength(1)
    expect(text.querySelector('[href]')).toBeNull()
    go('B')
    type('!')
    expect(last()).toBe(buttons(button('A', ' href="javascript:alert(1)"'), button('B!')))
  })

  it.each([
    ['with an attribute that nobody knows', button('A', ' href="/a" data-x="1"'), button('A', ' href="/a"')],
    ['with an address that runs something', button('A', ' href="javascript:alert(1)"'), null],
    ['with two links', button('A</a><a href="/b">B'), null],
  ])('keep their address when one %s is repaired', (_, content, expected) => {
    const made = repaired(readBlocks(content)[0]!, new BlockDocument(tableBlocks()))
    expect(made && writeBlocks([made])).toBe(expected)
  })

  it('stand where the toolbar says', async () => {
    const { editor, choose, last } = await open(TWO)
    act(() => editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0))))
    await choose('Placement', 'Center')
    expect(last()).toBe(TWO.replace('wp:buttons -->', 'wp:buttons {"layout":{"type":"flex","justifyContent":"center"}} -->'))
  })
})
