// @vitest-environment jsdom
import { readBlocks, writeBlocks } from '@openprim/blocks'
import { getSchema, type Editor } from '@tiptap/core'
import { EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { BlockDocument } from '../document/block-document'
import { documentExtensions } from '../document/schema'
import { selectBlocks } from '../editing/block-selection'
import { turnChoices, turnInto } from '../editing/commands'
import { change } from '../editing/history'
import { BlockEditor } from '../editor/BlockEditor'
import { textBlocks } from '../text'
import type { BlockEditorProps } from '../types'
import { changeTitles } from './accordion'
import { placeColumns } from './columns'
import { layoutBlocks } from './index'
import { COLUMN, HEADING, SPACER, TAB_LIST, TAB_PANEL } from './nodes'

const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const all = (...blocks: string[]) => blocks.join('\n\n')
const p = (text: string) => wrap('paragraph', '', `<p>${text}</p>`)
const group = (layout: string, ...blocks: string[]) => wrap('group', `{"layout":${layout}}`, `<div class="wp-block-group">${all(...blocks)}</div>`)
const BOX = '{"type":"constrained"}'
const ROW = '{"type":"flex","flexWrap":"nowrap"}'
const column = (width: string, ...blocks: string[]) => (
  wrap('column', width && `{"width":"${width}"}`, `<div class="wp-block-column"${width && ` style="flex-basis:${width}"`}>${all(...blocks)}</div>`)
)
const columns = (...blocks: string[]) => wrap('columns', '', `<div class="wp-block-columns">${all(...blocks)}</div>`)
const LINE = wrap('separator', '', '<hr class="wp-block-separator has-alpha-channel-opacity"/>')
const spacer = (height: string) => wrap('spacer', height === '100px' ? '' : `{"height":"${height}"}`, `<div style="height:${height}" aria-hidden="true" class="wp-block-spacer"></div>`)
const MORE = wrap('more', '', '<!--more-->')
const PAGE = wrap('nextpage', '', '<!--nextpage-->')
const entry = (title: string, blocks: string, level = 0) => wrap('accordion-item', '', `<div class="wp-block-accordion-item">${all(
  wrap('accordion-heading', level ? `{"level":${level}}` : '', `<h${level || 3} class="wp-block-accordion-heading has-icon has-icon-right"><button type="button" class="wp-block-accordion-heading__toggle"><span class="wp-block-accordion-heading__toggle-title">${title}</span><span class="wp-block-accordion-heading__toggle-icon" aria-hidden="true">+</span></button></h${level || 3}>`),
  wrap('accordion-panel', '', `<div role="region" class="wp-block-accordion-panel">${blocks}</div>`),
)}</div>`)
const accordion = (attributes: string, ...entries: string[]) => wrap('accordion', attributes, `<div role="group" class="wp-block-accordion">${all(...entries)}</div>`)
const tabs = (...parts: [name: string, blocks: string][]) => wrap('tabs', '', `<div class="wp-block-tabs">${all(
  wrap('tab-list', '', `<div role="tablist" class="wp-block-tab-list">${parts.map(([name]) => `<button type="button" role="tab">${name}</button>`).join('')}</div>`),
  wrap('tab-panels', '', `<div class="wp-block-tab-panels">${all(...parts.map(([name, blocks]) => (
    wrap('tab-panel', name && `{"label":"${name}"}`, `<section role="tabpanel" tabindex="0" class="wp-block-tab-panel">${blocks}</section>`)
  )))}</div>`),
)}</div>`)
const OLD_COLUMNS = wrap('text-columns', '', '<div class="wp-block-text-columns alignundefined columns-2"><div class="wp-block-column"><p>a</p></div><div class="wp-block-column"><p>b</p></div></div>')

const ALL_BLOCKS = [...textBlocks(), ...layoutBlocks()]

async function open(content: string, props: Partial<BlockEditorProps> = {}) {
  const onChange = vi.fn<(content: string) => void>()
  function Field() {
    const [value, setValue] = useState(content)
    return (
      <BlockEditor
        aria-label="Text"
        blocks={ALL_BLOCKS}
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
  /** Puts the cursor before or behind these words, or selects everything from them to others. */
  const go = (words: string, side: 'before' | 'behind' = 'behind', to?: string) => act(() => {
    const find = (searched: string) => {
      let found = -1
      editor.state.doc.descendants((node, position) => {
        const index = node.isText ? node.text!.indexOf(searched) : -1
        if (found < 0 && index >= 0) found = position + index
      })
      if (found < 0) throw new Error(`Not in the text: ${searched}`)
      return found
    }
    const from = find(words) + (side === 'behind' ? words.length : 0)
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to === undefined ? from : find(to) + to.length)))
  })
  /** From the line with the cursor to the block that holds it, with the button in the toolbar. */
  const up = (title: string) => fireEvent.click(screen.getByRole('button', { name: `Select what is around it: ${title}` }))
  /** Every line of the list that the button opens. Behind "/" there are only the first few until somebody types. */
  const offered = () => {
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    return screen.getAllByRole('option').map((option) => option.textContent ?? '')
  }
  const press = (key: string, more: object = {}) => fireEvent.keyDown(text, { key, ...more })
  const type = (words: string) => {
    for (const letter of words) act(() => {
      const { view, state } = editor
      const { from, to } = state.selection
      if (!view.someProp('handleTextInput', (use) => use(view, from, to, letter, () => state.tr.insertText(letter, from, to)))) view.dispatch(state.tr.insertText(letter, from, to))
    })
  }
  const paste = (html: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.assign(event, { clipboardData: { files: [], getData: (name: string) => (name === 'text/html' ? html : ''), setData: () => undefined, clearData: () => undefined } })
    act(() => { text.dispatchEvent(event) })
  }
  return { onChange, text, editor, go, up, offered, press, type, paste, container, last: () => onChange.mock.lastCall?.[0] }
}

describe('the layout blocks', () => {
  it('open everything they write, without a change', async () => {
    const content = all(
      group(BOX, p('a')), group(ROW, p('b')), columns(column('50%', p('c')), column('', p('d'))), LINE, spacer('100px'), MORE, PAGE,
      accordion('', entry('Q', p('A'))), tabs(['One', p('e')], ['Two', p('f')]), OLD_COLUMNS,
    )
    const { text, onChange } = await open(content)
    expect(text.querySelector('[data-closed]')).toBeNull()
    expect(text.querySelectorAll('[data-block^="core/tab"], [data-block^="core/accordion"]')).toHaveLength(9)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('have no problem that a tool can find', async () => {
    const { container, go } = await open(all(group(ROW, p('b')), columns(column('', p('d'))), spacer('100px'), MORE, accordion('', entry('Q', p('A'))), tabs(['One', p('e')], ['Two', p('f')])))
    go('b')
    expect(await axe(container)).toHaveNoViolations()
  })

  it('are in the list of blocks, but not their fixed parts', async () => {
    const { offered } = await open('')
    const titles = offered()
    for (const title of ['Group', 'Row', 'Stack', 'Grid', 'Columns', 'One third and two thirds', 'Line', 'Space', 'Read more', 'Page break', 'Accordion', 'Tabs']) {
      expect(titles.some((shown) => shown.startsWith(title))).toBe(true)
    }
    for (const title of ['Names of the tabs', 'Text of the entry', 'Text in columns', 'Accordion entry']) {
      expect(titles.some((shown) => shown.startsWith(title))).toBe(false)
    }
  })

  it.each([
    ['Page break', 'in a group', group(BOX, p('a'))],
    ['Read more', 'when the text has one', all(MORE, p('a'))],
  ])('do not offer "%s" %s', async (title, _, content) => {
    const { go, press, offered } = await open(content)
    go('a')
    press('Enter')
    const titles = offered()
    expect(titles.some((shown) => shown.startsWith('Tabs'))).toBe(true)
    expect(titles.some((shown) => shown.startsWith(title))).toBe(false)
  })

  it.each([
    ['Row', group(ROW)],
    ['One third', columns(column('33.33%'), column('66.66%'))],
    ['Accordion', accordion('', entry('', p('')))],
    ['Tabs', tabs(['', p('')], ['', p('')])],
  ])('start as WordPress starts them: %s', async (words, content) => {
    const { type, press, last } = await open('')
    type(`/${words}`)
    await screen.findAllByRole('option')
    press('Enter')
    expect(last()).toBe(content)
  })

  it('have words of the app', async () => {
    const { type } = await open('', { blocks: [...textBlocks(), ...layoutBlocks({ separator: 'Linie', separatorHint: 'Trennt' })] })
    type('/Linie')
    expect(await screen.findByRole('option')).toHaveTextContent('LinieTrennt')
  })

  it('call a row a row, whatever else its layout says', async () => {
    const { go, up } = await open(group('{"type":"flex","flexWrap":"wrap","justifyContent":"center"}', p('a')))
    go('a')
    up('Row')
    expect(screen.getByRole('toolbar', { name: 'Tools for this block: Row' })).toBeInTheDocument()
  })
})

describe('a pasted break', () => {
  it.each([
    ['a second "Read more"', all(MORE, p('a')), MORE, all(MORE, p('a'), MORE)],
    ['a page break in a group', group(BOX, p('a')), PAGE, group(BOX, p('a'), PAGE)],
  ])('is not lost: %s', async (_, content, pasted, expected) => {
    const { go, press, paste, last } = await open(content)
    go('a')
    press('Enter')
    paste(pasted)
    expect(last()).toBe(expected)
  })
})

describe('a line', () => {
  it('comes from three hyphens in an empty line, and writing goes on below', async () => {
    const { type, last } = await open('')
    type('---')
    type('x')
    expect(last()).toBe(all(LINE, p('x')))
  })

  it('brings the hyphens back with Backspace', async () => {
    const { type, press, last } = await open('')
    type('---')
    press('Backspace')
    expect(last()).toBe(p('---'))
  })

  it('does not come from hyphens in a line with words', async () => {
    const { go, type, last } = await open(p('One'))
    go('One', 'before')
    type('---')
    expect(last()).toBe(p('---One'))
  })

  it('comes from a pasted one', async () => {
    const { paste, last } = await open('')
    paste('<p>a</p><hr><p>b</p>')
    expect(last()).toBe(all(p('a'), LINE, p('b')))
  })
})

describe('a space', () => {
  it('changes with the arrow keys at its handle', async () => {
    const { last } = await open(all(p('a'), spacer('100px')))
    const handle = screen.getByRole('slider', { name: 'Size of the space' })
    fireEvent.keyDown(handle, { key: 'ArrowUp', shiftKey: true })
    expect(last()).toBe(all(p('a'), spacer('110px')))
  })

  it('is one change when it is pulled with the mouse', async () => {
    const { last, onChange } = await open(all(p('a'), spacer('100px')))
    const handle = screen.getByRole('slider')
    fireEvent.pointerDown(handle, { clientY: 0 })
    fireEvent.pointerMove(handle, { clientY: 20 })
    fireEvent.pointerMove(handle, { clientY: 40 })
    fireEvent.pointerUp(handle, { clientY: 40 })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(last()).toBe(all(p('a'), spacer('140px')))
  })
})

describe('a space in a row', () => {
  const inRow = (attributes: string, style: string) => wrap('spacer', attributes, `<div style="${style}" aria-hidden="true" class="wp-block-spacer"></div>`)
  const sized = (size: string) => inRow(`{"width":"0px","style":{"layout":{"flexSize":"${size}","selfStretch":"fixed"}}}`, 'height:100px;width:0px')
  const OLDER = inRow('{"width":"50px"}', 'height:100px;width:50px')

  it.each([
    ['a stored width', OLDER, sized('51px')],
    ['the width of its place', sized('59px'), sized('60px')],
  ])('goes on from %s', async (_, before, after) => {
    const { last } = await open(group(ROW, p('a'), before))
    const handle = screen.getByRole('slider', { name: 'Size of the space' })
    expect(handle).toHaveAttribute('aria-orientation', 'horizontal')
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(last()).toBe(group(ROW, p('a'), after))
  })

  it('gets its width in the settings, and has none there outside of a row', async () => {
    const { editor, last } = await open(all(spacer('100px'), group(ROW, p('a'), OLDER)))
    const select = (which: number) => act(() => {
      const places: number[] = []
      editor.state.doc.descendants((node, position) => { if (node.type.name === SPACER) places.push(position) })
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, places[which]!)))
    })
    select(0)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(screen.queryByRole('textbox', { name: 'Width in the row' })).toBeNull()
    select(1)
    fireEvent.change(screen.getByRole('textbox', { name: 'Width in the row' }), { target: { value: '60' } })
    expect(last()).toBe(all(spacer('100px'), group(ROW, p('a'), sized('60px'))))
  })

  it.each([
    ['as wide as it would be high', ROW, sized('100px')],
    ['as high as everywhere else outside of a row', BOX, spacer('100px')],
  ])('is new %s', async (_, layout, made) => {
    const { go, press, type, last } = await open(group(layout, p('a')))
    go('a')
    press('Enter')
    type('/Space')
    await screen.findAllByRole('option')
    press('Enter')
    expect(last()).toContain(made)
  })

  it('stays as it is stored while something else changes', async () => {
    const { go, type, last } = await open(group(ROW, p('a'), spacer('100px'), OLDER))
    go('a')
    type('b')
    expect(last()).toBe(group(ROW, p('ab'), spacer('100px'), OLDER))
  })
})

describe('keys in groups and columns', () => {
  it('Enter twice at the end leaves the columns, and not only one of them', async () => {
    const { go, press, type, last } = await open(columns(column('', p('a')), column('', p('b'))))
    go('a')
    press('Enter')
    press('Enter')
    type('x')
    expect(last()).toBe(all(columns(column('', p('a')), column('', p('b'))), p('x')))
  })

  it('Delete at the end of a column brings the next one in', async () => {
    const { go, press, type, last } = await open(columns(column('50%', p('a')), column('50%', p('b'), p('c'))))
    go('a')
    press('Delete')
    type('!')
    expect(last()).toBe(columns(column('50%', p('a!'), p('b'), p('c'))))
  })

  it('Delete at the end of a group selects it, and keeps what follows outside', async () => {
    const { go, press, editor, onChange } = await open(all(group(BOX, p('a')), p('b')))
    go('a')
    press('Delete')
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(onChange).not.toHaveBeenCalled()
  })

  it.each([
    ['a group', group(BOX, p('a'))],
    ['a column', columns(column('', p('a')), column('', p('b')))],
    ['an entry', accordion('', entry('Q', p('a')))],
  ])('Backspace at the start of the only line does nothing: %s', async (_, content) => {
    const { go, press, editor, onChange } = await open(content)
    go('a', 'before')
    press('Backspace')
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(onChange).not.toHaveBeenCalled()
  })

  it.each([
    ['columns', columns(column('', p('a')), column('', p('b')))],
    ['tabs', tabs(['One', p('b')])],
  ])('the line below %s does not go into them', async (_, box) => {
    const { go, press, editor, onChange } = await open(all(box, p('After')))
    go('After', 'before')
    press('Backspace')
    expect(editor.state.selection.from).toBe(0)
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('ArrowDown goes from selected columns to the first one, and from there to its text', async () => {
    const { press, type, editor, last } = await open(columns(column('', p('a')), column('', p('b'))))
    act(() => editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0))))
    press('ArrowDown')
    expect((editor.state.selection as NodeSelection).node.type.name).toBe('block_core__column')
    press('ArrowDown')
    type('x')
    expect(last()).toBe(columns(column('', p('xa')), column('', p('b'))))
  })
})

describe('columns', () => {
  it('get a new one beside the chosen one, as wide as that', async () => {
    const { go, up, last } = await open(columns(column('40%', p('a')), column('60%', p('b'))))
    go('a')
    up('Column')
    fireEvent.click(screen.getByRole('button', { name: 'Add a column' }))
    expect(last()).toBe(columns(column('40%', p('a')), column('40%'), column('60%', p('b'))))
  })

  it('say no place of their own when one of them does', async () => {
    const { editor, last } = await open(columns(column('', p('a')), column('', p('b'))))
    act(() => {
      change(editor, (tr) => {
        let first = -1
        tr.doc.descendants((node, position) => { if (first < 0 && node.type.name === COLUMN) first = position })
        tr.setSelection(NodeSelection.create(tr.doc, first))
        return placeColumns(tr, 'top')
      })
    })
    expect(last()).toBe(columns(column('', p('a')), column('', p('b')))
      .replace('<!-- wp:columns -->', '<!-- wp:columns {"verticalAlignment":null} -->')
      .replace('<!-- wp:column -->\n<div class="wp-block-column">', '<!-- wp:column {"verticalAlignment":"top"} -->\n<div class="wp-block-column is-vertically-aligned-top">'))
  })

  it.each([
    ['before', 't', columns(column('40%', p('a')), column('60%'), column('60%', p('b')))],
    ['after', 'y', columns(column('40%', p('a')), column('60%', p('b')), column('60%'))],
  ])('get one as wide as the chosen one with the key for a new block %s it, too', async (_, key, content) => {
    const start = columns(column('40%', p('a')), column('60%', p('b')))
    const { go, up, press, last } = await open(start)
    go('b')
    up('Column')
    press(key, { ctrlKey: true, altKey: true })
    expect(last()).toBe(content)
    press('z', { ctrlKey: true })
    expect(last()).toBe(start)
  })
})

describe('what a block becomes', () => {
  const turned = (content: string, name: string, count?: number) => {
    const [block] = readBlocks(content)
    const made = layoutBlocks().find(({ type }) => type.name === block!.name)?.turnsInto?.[name]?.(block!, count)
    return made && writeBlocks(made)
  }

  it('is what WordPress makes of it', () => {
    expect(turned(LINE, 'core/columns')).toBe(columns(column('100%', LINE)))
    expect(turned(LINE, 'core/group')).toBe(group(BOX, LINE))
    expect(turned(LINE, 'core/spacer')).toBe(spacer('100px'))
    expect(turned(group(BOX, p('a')), 'core/columns')).toBe(columns(column('100%', group(BOX, p('a')))))
    expect(turned(group(ROW, p('a'), p('b')), 'core/columns')).toBe(columns(column('', p('a')), column('', p('b'))))
    expect(turned(group(BOX, p('a')), 'core/cover')).toContain('<!-- wp:cover {"dimRatio":50} -->')
  })

  it('keeps the settings of a row that columns have, too', () => {
    const look = 'alignwide has-a-background-color has-background" style="padding-top:1em"'
    const settings = '"metadata":{"name":"N"},"align":"wide","style":{"spacing":{"padding":{"top":"1em"}}},"backgroundColor":"a"'
    const row = wrap('group', `{"tagName":"main",${settings},"layout":${ROW}}`, `<main class="wp-block-group ${look}>${p('a')}</main>`)
    expect(turned(row, 'core/columns')).toBe(wrap('columns', `{${settings}}`, `<div class="wp-block-columns ${look}>${column('', p('a'))}</div>`))
  })

  it('is no quote and nothing of its own kind when it is alone', () => {
    for (const content of [LINE, spacer('100px'), MORE, PAGE, group(BOX, p('a')), columns(column('', p('a')))]) {
      expect(turned(content, 'core/quote')).toBeNull()
      expect(turned(content, 'core/quote', 2)).toBe(wrap('quote', '', `<blockquote class="wp-block-quote">${content}</blockquote>`))
    }
    expect(turned(group(BOX, p('a')), 'core/group')).toBeNull()
    expect(turned(columns(column('', p('a'))), 'core/columns')).toBeNull()
  })

  it('is one quote for several blocks', () => {
    const parts = [LINE, group(BOX, p('a')), p('b')]
    const texts = new BlockDocument(ALL_BLOCKS)
    const { tr } = EditorState.create({ doc: texts.read(all(...parts), getSchema(documentExtensions(ALL_BLOCKS))) })
    selectBlocks(tr, 0, tr.doc.firstChild!.nodeSize)
    expect(turnChoices(tr, texts)).not.toContain('core/quote')
    selectBlocks(tr, 0, tr.doc.content.size)
    expect(turnInto(tr, texts, 'core/quote')).toBe(true)
    expect(texts.write(tr.doc)).toBe(wrap('quote', '', `<blockquote class="wp-block-quote">${all(...parts)}</blockquote>`))
  })

  it.each([
    [3, '33.33%'],
    [2, '50%'],
    [1, '100%'],
  ])('is one column for each of %i blocks', (count, width) => {
    const parts = ['One', 'Two', 'Three'].slice(0, count).map(p)
    const texts = new BlockDocument(ALL_BLOCKS)
    const { tr } = EditorState.create({ doc: texts.read(all(...parts), getSchema(documentExtensions(ALL_BLOCKS))) })
    selectBlocks(tr, 0, tr.doc.content.size)
    expect(turnInto(tr, texts, 'core/columns')).toBe(true)
    expect(texts.write(tr.doc)).toBe(columns(...parts.map((part) => column(width, part))))
  })

  it('keeps the words of old columns, or puts them into a box as they are', () => {
    const old = wrap('text-columns', '', '<div class="wp-block-text-columns alignundefined columns-2"><div class="wp-block-column"><p>One <strong>b</strong></p></div><div class="wp-block-column"><p>Two</p></div></div>')
    expect(turned(old, 'core/columns')).toBe(columns(column('', p('One <strong>b</strong>')), column('', p('Two'))))
    expect(turned(old, 'core/details')).toBe(wrap('details', '', `<details class="wp-block-details"><summary></summary>${old}</details>`))
    expect(turned(old, 'core/group')).toBe(group(BOX, old))
  })
})

describe('an accordion', () => {
  it('goes on from a title to its text with Enter', async () => {
    const { go, press, type, last } = await open(accordion('', entry('Q', p('A'))))
    go('Q')
    press('Enter')
    type('x')
    expect(last()).toBe(accordion('', entry('Q', p('xA'))))
  })

  it('gets one more entry beside the chosen one', async () => {
    const { go, up, last } = await open(accordion('{"headingLevel":2}', entry('Q', p('A'), 2), entry('R', p('B'), 2)))
    go('Q')
    up('Accordion entry')
    fireEvent.click(screen.getByRole('button', { name: 'Add an entry' }))
    expect(last()).toBe(accordion('{"headingLevel":2}', entry('Q', p('A'), 2), entry('', p(''), 2), entry('R', p('B'), 2)))
  })

  it('gives an entry from the key for a new block the look of the others, in one step', async () => {
    const start = accordion('{"headingLevel":2}', entry('Q', p('A'), 2), entry('R', p('B'), 2))
    const { go, up, press, last } = await open(start)
    go('Q')
    up('Accordion entry')
    press('y', { ctrlKey: true, altKey: true })
    expect(last()).toBe(accordion('{"headingLevel":2}', entry('Q', p('A'), 2), entry('', p(''), 2), entry('R', p('B'), 2)))
    press('z', { ctrlKey: true })
    expect(last()).toBe(start)
  })

  it('gives all titles the same level', async () => {
    const { editor, last } = await open(accordion('', entry('Q', p('A')), entry('R', p('B'))))
    act(() => { change(editor, (tr) => changeTitles(tr, 0, { level: 4 })) })
    expect(last()).toBe(accordion('{"headingLevel":4}', entry('Q', p('A'), 4), entry('R', p('B'), 4)))
  })

  it('does not lose its title alone', async () => {
    const { editor, press, onChange } = await open(accordion('', entry('Q', p('A'))))
    act(() => {
      let title = -1
      editor.state.doc.descendants((node, position) => { if (node.type.name === HEADING) title = position })
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, title)))
    })
    press('Delete')
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('tabs', () => {
  const two = tabs(['One', p('first')], ['Two', p('second')])
  const hidden = (text: HTMLElement) => [...text.querySelectorAll('[data-block="core/tab-panel"]')].map((panel) => panel.hasAttribute('hidden'))

  it('save a name on the button and in the panel, and Enter goes to the text', async () => {
    const { type, last } = await open(two)
    const name = screen.getByRole('textbox', { name: 'Name of tab 2 of 2' })
    act(() => name.focus())
    fireEvent.change(name, { target: { value: 'New' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    expect(last()).toBe(tabs(['One', p('first')], ['New', p('second')]))
    type('x')
    expect(last()).toBe(tabs(['One', p('first')], ['New', p('xsecond')]))
  })

  it('save a name with every letter, as one step', async () => {
    const { last } = await open(two)
    const name = screen.getByRole('textbox', { name: 'Name of tab 2 of 2' })
    act(() => name.focus())
    for (const typed of ['N', 'Ne', 'New', 'New ']) {
      fireEvent.change(name, { target: { value: typed } })
      expect(last()).toBe(tabs(['One', p('first')], [typed.trim(), p('second')]))
      expect(name).toHaveValue(typed)
    }
    fireEvent.keyDown(name, { key: 'z', ctrlKey: true })
    expect(last()).toBe(two)
    await waitFor(() => expect(name).toHaveValue('Two'))
  })

  it('save the same HTML of a name on the button and in the panel', async () => {
    const { last } = await open(tabs(['One', p('x')]))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name of tab 1 of 1' }), { target: { value: 'A bold & <more> "q"' } })
    expect(last()).toContain('<button type="button" role="tab">A bold &amp; &lt;more> "q"</button>')
    expect(last()).toContain('<!-- wp:tab-panel {"label":"A bold \\u0026amp; \\u0026lt;more\\u003e \\u0022q\\u0022"} -->')
  })

  it('keep bold words in a name when a tab moves', async () => {
    const [button, marker] = ['A <strong>bold</strong> &amp; &lt;more> "q"', 'A \\u003cstrong\\u003ebold\\u003c/strong\\u003e \\u0026amp; \\u0026lt;more\\u003e \\u0022q\\u0022']
    const content = (...order: [name: string, blocks: string][]) => tabs(...order).replace('>BOLD<', () => `>${button}<`).replace('"BOLD"', () => `"${marker}"`)
    const { go, up, press, last } = await open(content(['One', p('first')], ['BOLD', p('second')]))
    go('second')
    up('Tab')
    press('t', { ctrlKey: true, shiftKey: true, altKey: true })
    expect(last()).toBe(content(['BOLD', p('second')], ['One', p('first')]))
  })

  it('take only the words of a name that no button has', async () => {
    const { editor, last } = await open(tabs(['One', p('first')]))
    act(() => {
      let end = -1
      editor.state.doc.descendants((node, position) => { if (node.type.name === TAB_PANEL) end = position + node.nodeSize })
      const panel = editor.state.doc.nodeAt(end - editor.state.doc.resolve(end).nodeBefore!.nodeSize)!
      editor.view.dispatch(editor.state.tr.insert(end, panel.type.create({ values: { label: '<b>x</b> &amp; <img src="x" onerror="alert(1)">y' }, origin: null }, panel.content)))
    })
    expect(last()).toContain('<button type="button" role="tab">One</button><button type="button" role="tab">x &amp; y</button></div>')
  })

  it('show their colors on every name', async () => {
    const content = tabs(['One', p('first')]).replace('<!-- wp:tab-list -->', '<!-- wp:tab-list {"style":{"color":{"background":"#ddeeff"}}} -->')
      .replace('<button type', '<button class="has-background" style="background-color:#ddeeff" type')
    await open(content)
    expect(screen.getByRole('textbox', { name: 'Name of tab 1 of 1' })).toHaveStyle({ backgroundColor: '#ddeeff' })
  })

  it('lead from the first line of a tab up to its name, and from the selected names, too', async () => {
    const { editor, go, press } = await open(tabs(['One', p('first')], ['Two', all(p('second'), p('third'))]))
    const name = screen.getByRole('textbox', { name: 'Name of tab 2 of 2' })
    vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(true)
    go('third')
    press('ArrowUp')
    expect(name).not.toHaveFocus()
    go('second')
    press('ArrowUp')
    expect(name).toHaveFocus()

    act(() => editor.view.focus())
    expect(name).not.toHaveFocus()
    expect((editor.state.selection as NodeSelection).node.type.name).toBe(TAB_LIST)
    press('Enter')
    expect(name).toHaveFocus()
  })

  it('do not change a name that somebody only looks at', async () => {
    const { onChange } = await open(tabs(['<em>One</em>', p('first')]).replace('{"label":"<em>One</em>"}', '{"label":"One"}'))
    const name = screen.getByRole('textbox', { name: 'Name of tab 1 of 1' })
    act(() => name.focus())
    act(() => name.blur())
    expect(name).toHaveValue('One')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('show the one that somebody is in', async () => {
    const { text, go, onChange } = await open(two)
    expect(hidden(text)).toEqual([false, true])
    go('second')
    expect(hidden(text)).toEqual([true, false])
    act(() => screen.getByRole('textbox', { name: 'Name of tab 1 of 2' }).focus())
    expect(hidden(text)).toEqual([false, true])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('take their names along when they move, and back when that is undone', async () => {
    const { go, up, press, last } = await open(two)
    go('second')
    up('Tab')
    press('t', { ctrlKey: true, shiftKey: true, altKey: true })
    expect(last()).toBe(tabs(['Two', p('second')], ['One', p('first')]))
    press('z', { ctrlKey: true })
    expect(last()).toBe(two)
  })

  it('get one more, and lose the one that is shown', async () => {
    const { go, up, last } = await open(two)
    go('first')
    up('Tab')
    fireEvent.click(screen.getByRole('button', { name: 'Add a tab' }))
    expect(last()).toBe(tabs(['One', p('first')], ['Two', p('second')], ['', p('')]))
    go('second')
    up('Tab')
    fireEvent.click(screen.getByRole('button', { name: 'Remove this tab' }))
    expect(last()).toBe(tabs(['One', p('first')], ['', p('')]))
  })

  it('keep the names that only the buttons say', async () => {
    const onButtons = (content: string) => content.replace(/ \{"label":"[^"]*"\}/g, '')
    const { go, up, last } = await open(onButtons(two))
    go('first')
    up('Tab')
    fireEvent.click(screen.getByRole('button', { name: 'Add a tab' }))
    expect(last()).toBe(onButtons(tabs(['One', p('first')], ['Two', p('second')], ['', p('')])))
  })

  it('still open with the same tab when that one moves', async () => {
    const { go, up, press, last } = await open(two.replace('<!-- wp:tabs -->', '<!-- wp:tabs {"activeTabIndex":1} -->'))
    go('second')
    up('Tab')
    press('t', { ctrlKey: true, shiftKey: true, altKey: true })
    expect(last()).toBe(tabs(['Two', p('second')], ['One', p('first')]))
  })

  it('get an empty tab for the last one when a lock keeps them', async () => {
    const locked = (content: string) => content.replace('<!-- wp:tabs -->', '<!-- wp:tabs {"lock":{"remove":true}} -->')
    const { go, up, press, last } = await open(locked(tabs(['One', p('first')])))
    go('first')
    up('Tab')
    press('Delete')
    expect(last()).toBe(locked(tabs(['', p('')])))
  })

  it('go when the last one is deleted', async () => {
    const { go, up, press, last } = await open(all(p('a'), tabs(['One', p('first')])))
    go('first')
    up('Tab')
    press('Delete')
    expect(last()).toBe(p('a'))
  })
})

describe('dropping on the side of a block', () => {
  const [LEFT, RIGHT] = [5, 395]
  /** Drops on the block that starts at a position, and is 400 wide and 20 high. */
  function drop({ text, editor }: { text: HTMLElement; editor: Editor }, position: number, clientX: number, files: File[] = [], clientY = 10) {
    const { view } = editor
    vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: position + 2, inside: position + 1 })
    vi.spyOn(view.nodeDOM(position) as HTMLElement, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 400, top: 0, bottom: 20 } as DOMRect)
    const event = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), {
      clientX, clientY, dataTransfer: { files, types: files.length > 0 ? ['Files'] : [], getData: () => '' },
    })
    act(() => { text.dispatchEvent(event) })
  }
  /** Starts to pull the first block. */
  const pull = ({ editor }: { editor: Editor }) => {
    const node = NodeSelection.create(editor.state.doc, 0)
    editor.view.dragging = Object.assign({ slice: node.content(), move: true }, { node })
  }

  it.each([
    ['right', RIGHT, group(ROW, p('Two'), p('One'))],
    ['left', LEFT, group(ROW, p('One'), p('Two'))],
  ] as const)('puts the two into a row: %s', async (_, x, content) => {
    const opened = await open(all(p('One'), p('Two'), p('Three')))
    pull(opened)
    drop(opened, opened.editor.state.doc.firstChild!.nodeSize, x)
    expect(opened.last()).toBe(all(content, p('Three')))
  })

  it.each([
    ['outside of the block, where its handle is', -12, 10],
    ['near its top', LEFT, 2],
    ['near its bottom', RIGHT, 18],
  ] as const)('makes no row %s', async (_, x, y) => {
    const opened = await open(all(p('One'), p('Two'), p('Three')))
    pull(opened)
    drop(opened, opened.editor.state.doc.firstChild!.nodeSize, x, [], y)
    expect(opened.text.querySelector('[data-block="core/group"]')).toBeNull()
  })

  it('puts a file there after its upload', async () => {
    const blocks = ALL_BLOCKS.map((block) => (block.type.name === 'core/separator' ? { ...block, fromFile: () => ({ values: {}, fields: {}, children: [] }) } : block))
    const opened = await open(all(p('One'), p('Two')), { blocks, host: { uploadFile: () => Promise.resolve({ url: '/a.png' }) } })
    drop(opened, 0, LEFT, [new File(['x'], 'a.png', { type: 'image/png' })])
    await waitFor(() => expect(opened.last()).toBe(all(group(ROW, LINE, p('One')), p('Two'))))
  })
})
