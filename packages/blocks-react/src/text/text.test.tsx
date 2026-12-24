// @vitest-environment jsdom
import { readBlocks, writeBlocks } from '@openprim/blocks'
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { BlockEditor } from '../editor/BlockEditor'
import { layoutBlocks } from '../layout'
import type { BlockEditorProps } from '../types'
import { textBlocks } from './index'

const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const p = (text: string) => wrap('paragraph', '', `<p>${text}</p>`)
const h = (text: string, level = 2) => wrap('heading', level === 2 ? '' : `{"level":${level}}`, `<h${level} class="wp-block-heading">${text}</h${level}>`)
const li = (text: string, nested = '') => wrap('list-item', '', `<li>${text}${nested}</li>`)
const all = (...blocks: string[]) => blocks.join('\n\n')
const ul = (...items: string[]) => wrap('list', '', `<ul class="wp-block-list">${all(...items)}</ul>`)
const ol = (...items: string[]) => wrap('list', '{"ordered":true}', `<ol class="wp-block-list">${all(...items)}</ol>`)
const quote = (by: string, ...blocks: string[]) => wrap('quote', '', `<blockquote class="wp-block-quote">${all(...blocks)}${by && `<cite>${by}</cite>`}</blockquote>`)
const code = (text: string) => wrap('code', '', `<pre class="wp-block-code"><code>${text}</code></pre>`)
const pre = (text: string) => wrap('preformatted', '', `<pre class="wp-block-preformatted">${text}</pre>`)
const verse = (text: string) => wrap('verse', '', `<pre class="wp-block-verse">${text}</pre>`)
const pullquote = (text: string, by = '') => wrap('pullquote', '', `<figure class="wp-block-pullquote"><blockquote><p>${text}</p>${by && `<cite>${by}</cite>`}</blockquote></figure>`)
const details = (title: string, ...blocks: string[]) => wrap('details', '', `<details class="wp-block-details"><summary>${title}</summary>${all(...blocks)}</details>`)

async function open(content: string, props: Partial<BlockEditorProps> = {}) {
  const onChange = vi.fn<(content: string) => void>()
  const blocks = textBlocks()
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
  return { onChange, text, editor, go, press, type, paste, container, last: () => onChange.mock.lastCall?.[0] }
}

describe('the text blocks', () => {
  it('open everything they write, without a change', async () => {
    const content = all(
      p('One'), h('Two', 3), ul(li('a', ol(li('b')))), quote('Who', p('q')), pullquote('x', 'y'), code('a\n  b'), pre('a<br>b'), verse('a<br>b'),
      details('t', p('in')), '<!-- wp:math /-->', '<!-- wp:footnotes /-->',
    )
    const { text, onChange } = await open(content)
    expect(text.querySelector('[data-closed]')).toBeNull()
    expect(text.querySelectorAll('[data-block]').length).toBeGreaterThanOrEqual(14)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('open lists and quotes of older versions, and write only the changed one in the way of today', async () => {
    const oldList = wrap('list', '', '<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul>')
    const oldQuote = wrap('quote', '', '<blockquote class="wp-block-quote"><p>q</p><cite>Who</cite></blockquote>')
    const { go, type, last } = await open(all(oldList, oldQuote))
    go('c')
    type('!')
    expect(last()).toBe(all(ul(li('a'), li('b', ul(li('c!')))), oldQuote))
  })

  it('open an item without its list in a text that opens', async () => {
    const { text, go, type, last } = await open(details('t', li('a'), p('in')))
    expect(text.querySelector('[data-closed]')).toBeNull()
    go('a')
    type('!')
    expect(last()).toBe(details('t', li('a!'), p('in')))
  })

  it('offer no item in a text that opens', async () => {
    const { go, type, press } = await open(details('t', p('in')))
    go('in')
    press('Enter')
    type('/list')
    const titles = (await screen.findAllByRole('option')).map((option) => option.textContent ?? '')
    expect(titles.some((shown) => shown.startsWith('Bulleted list'))).toBe(true)
    expect(titles.some((shown) => shown.startsWith('List item'))).toBe(false)
  })

  it('are in the list of blocks, but not the footnotes and the list item', async () => {
    await open('')
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    const titles = (await screen.findAllByRole('option')).map((option) => option.textContent ?? '')
    for (const title of ['Paragraph', 'Heading', 'Bulleted list', 'Numbered list', 'Quote', 'Pull quote', 'Code', 'Poem', 'Text that opens', 'Formula']) {
      expect(titles.some((shown) => shown.startsWith(title))).toBe(true)
    }
    expect(titles.some((shown) => shown.startsWith('Footnotes') || shown.startsWith('List item'))).toBe(false)
  })

  it('have words of the app', async () => {
    const { type } = await open('', { blocks: textBlocks({ quote: 'Zitat', quoteHint: 'Fremde Worte' }) })
    type('/Zitat')
    expect(await screen.findByRole('option')).toHaveTextContent('ZitatFremde Worte')
  })

  it('have no problem that a tool can find', async () => {
    const { container, go } = await open(all(p('One'), ul(li('a')), quote('Who', p('q')), pullquote('x'), details('t', p('in')), code('c')))
    go('a')
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('typing at the start of a line', () => {
  it.each([
    ['# ', h('x', 1)],
    ['## ', h('x')],
    ['###### ', h('x', 6)],
    ['- ', ul(li('x'))],
    ['* ', ul(li('x'))],
    ['1. ', ol(li('x'))],
    ['1) ', ol(li('x'))],
    ['> ', quote('', p('x'))],
    ['```', code('x')],
  ])('makes a block of "%s"', async (typed, content) => {
    const { type, last } = await open('')
    type(`${typed}x`)
    expect(last()).toBe(content)
  })

  it.each(['####### ', '2. ', '+ ', '-x'])('leaves "%s" as it is', async (typed) => {
    const { type, last } = await open('')
    type(`${typed}x`)
    expect(last()).toBe(p(`${typed}x`))
  })

  it('keeps the words that were there, and brings back the signs with Backspace', async () => {
    const { go, type, press, last } = await open(p('One <strong>two</strong>'))
    go('One', 'before')
    type('## ')
    expect(last()).toBe(h('One <strong>two</strong>'))
    press('Backspace')
    expect(last()).toBe(p('## One <strong>two</strong>'))
  })

  it.each([
    ['# ', wrap('heading', '{"level":1,"textColor":"red"}', '<h1 class="wp-block-heading has-red-color has-text-color">x</h1>')],
    ['- ', ul(wrap('list-item', '{"textColor":"red"}', '<li class="has-red-color has-text-color">x</li>'))],
    ['> ', quote('', wrap('paragraph', '{"textColor":"red"}', '<p class="has-red-color has-text-color">x</p>'))],
  ])('keeps the settings of the paragraph with "%s"', async (typed, content) => {
    const { go, type, last } = await open(wrap('paragraph', '{"textColor":"red"}', '<p class="has-red-color has-text-color">x</p>'))
    go('x', 'before')
    type(typed)
    expect(last()).toBe(content)
  })

  it('does nothing in the middle of a text or in another block', async () => {
    const { go, type, last } = await open(all(p('One'), h('Two')))
    go('One')
    type('# ')
    go('Two', 'before')
    type('- ')
    expect(last()).toBe(all(p('One# '), h('- Two')))
  })

  it('makes code of words between backticks', async () => {
    const { type, last } = await open('')
    type('a `b`')
    expect(last()).toBe(p('a <code>b</code>'))
  })
})

describe('lists', () => {
  it('move an item in and out with Tab', async () => {
    const { go, press, last } = await open(ul(li('a'), li('b'), li('c')))
    go('b', 'before')
    press('Tab')
    expect(last()).toBe(ul(li('a', ul(li('b'))), li('c')))
    go('c', 'before')
    press('Tab')
    expect(last()).toBe(ul(li('a', ul(li('b'), li('c')))))
    press('Tab')
    expect(last()).toBe(ul(li('a', ul(li('b', ul(li('c')))))))
    press('Tab', { shiftKey: true })
    press('Tab', { shiftKey: true })
    expect(last()).toBe(ul(li('a', ul(li('b'))), li('c')))
  })

  it('take along what stands behind an item that moves out', async () => {
    const { go, press, last } = await open(ul(li('a', ul(li('b'), li('c'), li('d'))), li('e')))
    go('c', 'before')
    press('Tab', { shiftKey: true })
    expect(last()).toBe(ul(li('a', ul(li('b'))), li('c', ul(li('d'))), li('e')))
  })

  it('move several items at once, and keep the kind of the list', async () => {
    const { go, press, last } = await open(ol(li('a'), li('b'), li('c')))
    go('b', 'before', 'c')
    press('Tab')
    expect(last()).toBe(ol(li('a', ol(li('b'), li('c')))))
  })

  it('leave Tab to the browser where it does nothing', async () => {
    const { go, press, onChange } = await open(ul(li('one'), li('two')))
    go('one', 'before')
    // The answer says whether the browser goes on.
    expect(press('Tab')).toBe(true)
    go('tw')
    expect(press('Tab')).toBe(true)
    expect(press('Tab', { shiftKey: true })).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('split an item with Enter, and end with Enter in an empty one', async () => {
    const { go, press, last } = await open(ul(li('one'), li('two')))
    go('on')
    press('Enter')
    expect(last()).toBe(ul(li('on'), li('e'), li('two')))
    go('two')
    press('Enter')
    press('Enter')
    expect(last()).toBe(all(ul(li('on'), li('e'), li('two')), p('')))
  })

  it('go up one level with Enter in an empty inner item', async () => {
    const { go, press, last } = await open(ul(li('a', ul(li('b')))))
    go('b')
    press('Enter')
    press('Enter')
    expect(last()).toBe(ul(li('a', ul(li('b'))), li('')))
  })

  it('have buttons for it, and for the numbers', async () => {
    const { go, last } = await open(ul(li('a'), li('b')))
    go('b')
    expect(screen.getByRole('button', { name: 'Move out' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Move in' }))
    expect(last()).toBe(ul(li('a', ul(li('b')))))
    fireEvent.click(screen.getByRole('button', { name: /^Select what is around it/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Numbered list' }))
    expect(last()).toBe(ul(li('a', ol(li('b')))))
  })

  it('show the first number and the style of the numbers', async () => {
    const { text } = await open(wrap('list', '{"ordered":true,"start":3,"type":"upper-roman"}', `<ol start="3" style="list-style-type:upper-roman" class="wp-block-list">${li('a')}</ol>`))
    const list = text.querySelector('ol')
    expect(list).toHaveAttribute('start', '3')
    expect(list).toHaveAttribute('data-numbers', 'upper-roman')
  })
})

describe('quotes and lines', () => {
  it('leave a quote with Enter in an empty last line', async () => {
    const { go, press, type, last } = await open(quote('Who', p('q')))
    go('q')
    press('Enter')
    press('Enter')
    type('x')
    expect(last()).toBe(all(quote('Who', p('q')), p('x')))
  })

  it('make a new line in code, and leave it with the third Enter', async () => {
    const { go, press, type, last } = await open(code('a'))
    go('a')
    press('Enter')
    type('b')
    expect(last()).toBe(code('a\nb'))
    press('Enter')
    press('Enter')
    press('Enter')
    type('c')
    expect(last()).toBe(all(code('a\nb'), p('c')))
  })

  it('make a new line at the end of a pull quote', async () => {
    const { go, press, type, last } = await open(pullquote('a', 'Who'))
    go('a')
    press('Enter')
    type('b')
    expect(last()).toBe(pullquote('a<br>b', 'Who'))
  })

  it('save the lines of a poem as tags', async () => {
    const { go, press, type, last } = await open(verse('a'))
    go('a')
    press('Enter')
    type('b')
    expect(last()).toBe(verse('a<br>b'))
  })
})

describe('pasting', () => {
  it.each([
    ['a heading', '<h4>Big</h4><p>x</p>', all(h('Big', 4), p('x'))],
    ['a list in a list', '<ul><li>a<ol start="3"><li>b</li></ol></li><li><p>c</p></li></ul><p>x</p>', all(ul(li('a', wrap('list', '{"ordered":true,"start":3}', `<ol start="3" class="wp-block-list">${li('b')}</ol>`)), li('c')), p('x'))],
    ['a list beside its item', '<ul><li>a</li><ul><li>b</li></ul></ul><p>x</p>', all(ul(li('a', ul(li('b')))), p('x'))],
    ['a quote', '<blockquote><p>q</p><footer>Who</footer></blockquote><p>x</p>', all(quote('Who', p('q')), p('x'))],
    ['code', '<pre><code>a &lt; <span>b</span>\n  c\n</code></pre><p>x</p>', all(code('a &lt; b\n  c'), p('x'))],
    ['a text with its spaces', '<pre>a  <b>b</b>\nc</pre><p>x</p>', all(pre('a  <strong>b</strong><br>c'), p('x'))],
    ['details', '<details><summary>t</summary><p>in</p></details><p>x</p>', all(details('t', p('in')), p('x'))],
  ])('reads %s', async (_, html, content) => {
    const { paste, last } = await open('')
    paste(html)
    expect(last()).toBe(content)
  })
})

describe('elements of another page', () => {
  it('stay in their own document, where no picture loads', () => {
    const { body } = document.implementation.createHTMLDocument('')
    body.innerHTML = '<h3>a <img src="/a.png"><p>b</p></h3>'
    const made = vi.spyOn(document, 'createElement')
    const heading = textBlocks().find(({ type }) => type.name === 'core/heading')!.fromElement!(body.firstElementChild!, () => [])
    expect(made).not.toHaveBeenCalled()
    made.mockRestore()
    expect(heading?.fields).toEqual({ content: 'a <img src="/a.png"><br>b' })
  })
})

describe('turning into another block', () => {
  const turn = (content: string, name: string): string | null => {
    const [block] = readBlocks(content)
    const known = textBlocks().find(({ type }) => type.name === block!.name)
    const made = known?.turnsInto?.[`core/${name}`]?.(block!)
    return made ? made.map((one) => writeBlocks([one])).join('\n\n') : null
  }
  const boxed = (block: string) => wrap('columns', '', `<div class="wp-block-columns">${wrap('column', '{"width":"100%"}', `<div class="wp-block-column" style="flex-basis:100%">${block}</div>`)}</div>`)

  it.each([
    [p('One'), 'heading', h('One')],
    [p('One'), 'list', ul(li('One'))],
    [p('One'), 'quote', quote('', p('One'))],
    [p('One'), 'pullquote', pullquote('One')],
    [p('One<br>two'), 'code', code('One\ntwo')],
    [p('One'), 'preformatted', pre('One')],
    [p('One'), 'verse', verse('One')],
    [p('One'), 'details', details('', p('One'))],
    [p('One'), 'columns', boxed(p('One'))],
    [p('One'), 'group', wrap('group', '{"layout":{"type":"constrained"}}', `<div class="wp-block-group">${p('One')}</div>`)],
    [p('One'), 'buttons', wrap('buttons', '', `<div class="wp-block-buttons">${wrap('button', '', '<div class="wp-block-button"><a class="wp-block-button__link wp-element-button">One</a></div>')}</div>`)],
    [h('One', 3), 'paragraph', p('One')],
    [h('One'), 'quote', quote('', h('One'))],
    [ul(li('a', ul(li('b'))), li('c')), 'paragraph', all(p('a'), p('b'), p('c'))],
    [ul(li('a'), li('b')), 'heading', all(h('a'), h('b'))],
    [quote('Who', p('q')), 'paragraph', all(p('q'), p('Who'))],
    [quote('Who', p('q'), p('r')), 'pullquote', pullquote('q<br>r', 'Who')],
    [pullquote('x', 'y'), 'quote', quote('y', p('x'))],
    [code('a\nb'), 'paragraph', p('a<br>b')],
    [code('&lt;b&gt;x&lt;/b&gt;'), 'html', wrap('html', '', '<b>x</b>')],
    [verse('a<br>b'), 'code', null],
    [verse('a<br>b'), 'preformatted', pre('a<br>b')],
    [quote('', details('t', p('x'))), 'paragraph', null],
  ])('%s to %s', (content, name, expected) => {
    expect(turn(content, name)).toBe(expected)
  })

  it('takes along what the other block can show, but no style of the old one', () => {
    const content = wrap('paragraph', '{"dropCap":true,"className":"mine is-style-text-display","textColor":"red"}', '<p class="has-drop-cap mine is-style-text-display has-red-color has-text-color">x</p>')
    expect(turn(content, 'verse')).toBe(wrap('verse', '{"className":"mine","textColor":"red"}', '<pre class="wp-block-verse mine has-red-color has-text-color">x</pre>'))
  })

  it.each([
    [
      'an old alignment', wrap('heading', '{"textAlign":"center"}', '<h2 class="wp-block-heading has-text-align-center">x</h2>'), 'paragraph',
      wrap('paragraph', '{"style":{"typography":{"textAlign":"center"}}}', '<p class="has-text-align-center">x</p>'),
    ],
    [
      'the settings of a pull quote', wrap('pullquote', '{"textColor":"red"}', '<figure class="wp-block-pullquote has-red-color has-text-color"><blockquote><p>x</p></blockquote></figure>'), 'quote',
      wrap('quote', '{"textColor":"red"}', `<blockquote class="wp-block-quote has-red-color has-text-color">${p('x')}</blockquote>`),
    ],
    [
      'the settings of a text for the item', wrap('paragraph', '{"anchor":"a","fontSize":"large"}', '<p id="a" class="has-large-font-size">x</p>'), 'list',
      ul(wrap('list-item', '{"fontSize":"large","anchor":"a"}', '<li id="a" class="has-large-font-size">x</li>')),
    ],
    [
      'the settings of a list, and its anchor only once',
      wrap('list', '{"anchor":"a","fontSize":"large"}', `<ul id="a" class="wp-block-list has-large-font-size">${li('x')}\n\n${li('y')}</ul>`), 'paragraph',
      all(wrap('paragraph', '{"fontSize":"large","anchor":"a"}', '<p class="has-large-font-size" id="a">x</p>'), wrap('paragraph', '{"fontSize":"large"}', '<p class="has-large-font-size">y</p>')),
    ],
    [
      'everything of a paragraph in a quote', quote('', wrap('paragraph', '{"dropCap":true}', '<p class="has-drop-cap">x</p>')), 'paragraph',
      wrap('paragraph', '{"dropCap":true}', '<p class="has-drop-cap">x</p>'),
    ],
    [
      'the settings of a text for the button', wrap('paragraph', '{"anchor":"a","textColor":"red"}', '<p class="has-red-color has-text-color" id="a">x</p>'), 'buttons',
      wrap('buttons', '', `<div class="wp-block-buttons">${wrap('button', '{"textColor":"red","anchor":"a"}', '<div class="wp-block-button" id="a"><a class="wp-block-button__link has-red-color has-text-color wp-element-button">x</a></div>')}</div>`),
    ],
    [
      'the address of the only link for the button', p('<a href="/a">One</a> two'), 'buttons',
      wrap('buttons', '', `<div class="wp-block-buttons">${wrap('button', '', '<div class="wp-block-button"><a class="wp-block-button__link wp-element-button" href="/a">One two</a></div>')}</div>`),
    ],
  ])('keeps %s', (_, content, name, expected) => {
    expect(turn(content, name)).toBe(expected)
  })

  it('makes no button of a link that no button may have', () => {
    expect(turn(p('<a href="ftp://example.com/a">One</a>'), 'buttons')).toBeNull()
    expect(turn(p('<a href="ftp://example.com/a">One</a>'), 'heading')).toBe(h('<a href="ftp://example.com/a">One</a>'))
  })

  it('makes blocks of HTML that is in no block, in one step', async () => {
    const { editor, last, press } = await open('<p>One</p><h2>Two</h2>')
    act(() => editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0))))
    fireEvent.keyDown(screen.getByRole('button', { name: 'HTML without a block: turn into another block' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Blocks' }))
    expect(last()).toBe(all(p('One'), h('Two')))
    press('z', { ctrlKey: true })
    expect(last()).toBe('<p>One</p><h2>Two</h2>')
  })

  it('makes one quote of several paragraphs', async () => {
    const { go, last } = await open(all(p('One'), p('Two')))
    go('One', 'before', 'Two')
    fireEvent.keyDown(screen.getByRole('button', { name: /turn into another block$/ }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Quote' }))
    expect(last()).toBe(quote('', p('One'), p('Two')))
  })
})

describe('an item of a list that becomes another block', () => {
  const blocks = [...textBlocks(), ...layoutBlocks()]
  const titles = (...names: string[]) => names.map((name) => blocks.find(({ type }) => type.name === `core/${name}`)!.choices[0].title)
  const openMenu = () => fireEvent.keyDown(screen.getByRole('button', { name: /turn into another block$/ }), { key: 'Enter' })
  const group = (...inside: string[]) => wrap('group', '{"layout":{"type":"constrained"}}', `<div class="wp-block-group">${all(...inside)}</div>`)
  const columns = (inside: string) => wrap('columns', '', `<div class="wp-block-columns">${wrap('column', '{"width":"100%"}', `<div class="wp-block-column" style="flex-basis:100%">${inside}</div>`)}</div>`)

  async function turnItems(content: string, name: string, first: string, last = first) {
    const opened = await open(content, { blocks })
    opened.go(first, 'before', last === first ? undefined : last)
    openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: titles(name)[0]! }))
    return opened
  }

  it.each([
    ['the first one', ul(li('a'), li('b')), 'a', all(p('a'), ul(li('b')))],
    ['one in the middle', ol(li('a'), li('b'), li('c')), 'b', all(ol(li('a')), p('b'), ol(li('c')))],
    ['the last one', ul(li('a'), li('b')), 'b', all(ul(li('a')), p('b'))],
    ['the only one', ul(li('a')), 'a', p('a')],
    ['one with a list in it', ul(li('a', ol(li('b'))), li('c')), 'a', all(p('a'), ol(li('b')), ul(li('c')))],
    ['one in another item', ul(li('a', ul(li('b'), li('c', ul(li('d'))), li('e'))), li('f')), 'c', all(ul(li('a', ul(li('b')))), p('c'), ul(li('d')), ul(li('e')), ul(li('f')))],
    ['the only one in another item', ul(li('a', ul(li('b')))), 'b', all(ul(li('a')), p('b'))],
    ['one in a quote', quote('Who', ul(li('a'), li('b'))), 'b', quote('Who', ul(li('a')), p('b'))],
  ])('is a paragraph, and nothing gets lost: %s', async (_, content, words, expected) => {
    expect((await turnItems(content, 'paragraph', words)).last()).toBe(expected)
  })

  it.each([
    ['group', group(li('b', ul(li('c'))))],
    ['details', details('', li('b', ul(li('c'))))],
    ['columns', columns(li('b', ul(li('c'))))],
  ])('stands in a %s without its list, as in WordPress', async (name, expected) => {
    const { last } = await turnItems(ul(li('a'), li('b', ul(li('c'))), li('d')), name, 'b')
    expect(last()).toBe(all(ul(li('a')), expected, ul(li('d'))))
  })

  it.each([
    ['group', group(li('a'), li('b'))],
    ['quote', quote('', li('a'), li('b'))],
  ])('goes into one %s with others', async (name, expected) => {
    const { last } = await turnItems(ul(li('a'), li('b'), li('c')), name, 'a', 'b')
    expect(last()).toBe(all(expected, ul(li('c'))))
  })

  it.each([
    ['one', 'a', ['paragraph', 'details', 'group', 'columns']],
    ['several', 'b', ['details', 'group', 'columns', 'quote']],
  ])('is offered what WordPress offers for %s', async (_, last, names) => {
    const { go } = await open(ul(li('a'), li('b')), { blocks })
    go('a', 'before', last)
    openMenu()
    const offered = (await screen.findAllByRole('menuitem')).map((item) => item.textContent)
    expect(offered).toEqual(titles(...names))
  })

  it('keeps the cursor and its settings, and comes back in one step', async () => {
    const content = ul(li('One'), wrap('list-item', '{"textColor":"red"}', '<li class="has-red-color has-text-color">Two</li>'), li('Three'))
    const { go, type, press, last } = await open(content, { blocks })
    go('Tw')
    openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Paragraph' }))
    const red = (words: string) => wrap('paragraph', '{"textColor":"red"}', `<p class="has-red-color has-text-color">${words}</p>`)
    expect(last()).toBe(all(ul(li('One')), red('Two'), ul(li('Three'))))
    type('x')
    expect(last()).toBe(all(ul(li('One')), red('Twxo'), ul(li('Three'))))
    press('z', { ctrlKey: true })
    press('z', { ctrlKey: true })
    expect(last()).toBe(content)
  })
})

describe('settings', () => {
  it('changes a list, details and a paragraph', async () => {
    const { go, last } = await open(all(p('One'), details('t', p('in'))))
    go('One')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Large first letter' }))
    expect(last()).toContain(wrap('paragraph', '{"dropCap":true}', '<p class="has-drop-cap">One</p>'))
    go('t')
    fireEvent.click(screen.getByRole('switch', { name: 'Open from the start' }))
    const name = screen.getByRole('textbox', { name: 'Name of the group' })
    fireEvent.change(name, { target: { value: 'faq' } })
    fireEvent.blur(name)
    expect(last()).toContain('<!-- wp:details {"showContent":true} -->\n<details class="wp-block-details" name="faq" open><summary>t</summary>')
  })
})

describe('a formula', () => {
  it('is saved with every letter, and with its drawing as soon as it is complete', async () => {
    const { text, last } = await open('<!-- wp:math /-->')
    const field = await within(text).findByRole('textbox', { name: 'Formula as LaTeX' })
    fireEvent.focus(field)
    fireEvent.change(field, { target: { value: '\\frac{a' } })
    expect(last()).toBe(wrap('math', '', '<div class="wp-block-math"><math display="block"><semantics><annotation encoding="application/x-tex">\\frac{a</annotation></semantics></math></div>'))
    expect(await within(text).findByText(/not a complete formula/)).toBeInTheDocument()
    fireEvent.change(field, { target: { value: 'a < b' } })
    expect(last()).toContain('<annotation encoding="application/x-tex">a &lt; b</annotation>')
    await waitFor(() => expect(last()).toContain('<mi>a</mi>'))
    expect(last()).toMatch(/^<!-- wp:math -->\n<div class="wp-block-math"><math display="block">/)
    await waitFor(() => expect(text.querySelector('math')).not.toBeNull())
  })
})

describe('several formulas', () => {
  const formula = (latex: string) => wrap('math', '', `<div class="wp-block-math"><math display="block"><semantics><annotation encoding="application/x-tex">${latex}</annotation></semantics></math></div>`)

  it.each([
    ['one that is not complete', '\\frac{a'],
    ['one that loads a picture', '\\includegraphics{/a.png}'],
    ['one that would become millions of letters', `\\def\\a{${'x'.repeat(5000)}}${'\\a '.repeat(990)}`],
  ])('are drawn beside %s', async (_, latex) => {
    const { text, onChange } = await open(all(formula(latex), formula('x^2')))
    expect(await within(text).findByText(/not a complete formula/)).toBeInTheDocument()
    await waitFor(() => expect(text.querySelector('msup')).not.toBeNull())
    expect(text.querySelectorAll('math')).toHaveLength(1)
    expect(text.querySelector('[src]')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })
})

it('draws a formula without the name that it gives itself', async () => {
  const { text } = await open(wrap('math', '', '<div class="wp-block-math"><math display="block"><semantics><annotation encoding="application/x-tex">\\begin{matrix}a\\\\def\\end{matrix}\\label{root}\\tag{1}</annotation></semantics></math></div>'))
  await waitFor(() => expect(text.querySelector('math')).not.toBeNull())
  expect(text.querySelector('#root')).toBeNull()
})

describe('footnotes', () => {
  it('show what the app says about them', async () => {
    const previewBlock = vi.fn(async () => '<ol><li>My note</li></ol>')
    const { text } = await open('<!-- wp:footnotes /-->', { host: { previewBlock } })
    // A link in it would leave the editor.
    expect((await within(text).findByText('My note')).closest('[inert]')).not.toBeNull()
  })
})
