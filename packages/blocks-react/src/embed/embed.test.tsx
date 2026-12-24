// @vitest-environment jsdom
import { closeBlock, readBlocks, writeBlocks } from '@openprim/blocks'
import { embedServices, embed as embedType } from '@openprim/blocks/embed'
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { BlockEditor } from '../editor/BlockEditor'
import { textBlocks } from '../text'
import type { BlockEditorHost, HostEmbed } from '../types'
import { embedAddress, serviceIn, shapeOf, valuesFor } from './address'
import { joinCode, splitCode } from './code-parts'
import { embedBlocks } from './index'
import { SERVICES } from './services'

const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const p = (text: string) => wrap('paragraph', '', `<p>${text}</p>`)
const all = (...blocks: string[]) => blocks.join('\n\n')
const embed = (attributes: string, classes: string, address: string, caption = '') => (
  wrap('embed', attributes, `<figure class="${classes}"><div class="wp-block-embed__wrapper">\n${address}\n</div>${caption}</figure>`)
)

const FILM = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
const SHAPE = 'wp-embed-aspect-16-9 wp-has-aspect-ratio'
const film = embed(
  `{"url":"${FILM}","type":"video","providerNameSlug":"youtube","responsive":true,"className":"${SHAPE}"}`,
  `wp-block-embed is-type-video is-provider-youtube wp-block-embed-youtube ${SHAPE}`, FILM,
)
const page = embed('{"url":"https://example.com"}', 'wp-block-embed', 'https://example.com')
const PLAYER: HostEmbed = { provider: 'YouTube', type: 'video', html: '<iframe width="200" height="113" src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>' }

async function open(content: string, host: BlockEditorHost = {}) {
  const onChange = vi.fn<(content: string) => void>()
  const blocks = [...textBlocks(), ...embedBlocks()]
  function Text() {
    const [value, setValue] = useState(content)
    return <BlockEditor aria-label="Text" blocks={blocks} host={host} value={value} onValueChange={(changed) => { onChange(changed); setValue(changed) }} />
  }
  const { container } = render(<Text />)
  const text = await screen.findByRole('textbox', { name: 'Text' })
  const { editor } = text as HTMLElement & { editor: Editor }
  act(() => editor.view.focus())
  fireEvent.focusIn(text)
  /** Puts the cursor behind these words. */
  const go = (words: string) => act(() => {
    let found = -1
    editor.state.doc.descendants((node, position) => { if (found < 0 && node.text?.includes(words)) found = position + node.text.indexOf(words) + words.length })
    if (found < 0) throw new Error(`Not in the text: ${words}`)
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, found)))
  })
  const select = (position = 0) => act(() => editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position))))
  const press = (key: string, more: object = {}) => fireEvent.keyDown(text, { key, ...more })
  const paste = (data: Record<string, string>) => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.assign(event, { clipboardData: { files: [], getData: (name: string) => data[name] ?? '', setData: () => undefined, clearData: () => undefined } })
    act(() => { text.dispatchEvent(event) })
  }
  const type = (words: string) => {
    for (const letter of words) act(() => {
      const { view, state } = editor
      const { from, to } = state.selection
      if (!view.someProp('handleTextInput', (use) => use(view, from, to, letter, () => state.tr.insertText(letter, from, to)))) view.dispatch(state.tr.insertText(letter, from, to))
    })
  }
  return { onChange, text, editor, container, go, select, press, paste, type, last: () => onChange.mock.lastCall?.[0] }
}

describe('the embed blocks', () => {
  it('open everything they write, without a change', async () => {
    const { text, onChange } = await open(all(film, page, '<!-- wp:embed /-->', wrap('html', '', '<p>x</p>'), '<!-- wp:html /-->', wrap('shortcode', '', '[x]')))
    expect(await within(text).findByDisplayValue('[x]')).toBeInTheDocument()
    expect(text.querySelector('[data-closed]')).toBeNull()
    expect(text.querySelectorAll('[data-block]')).toHaveLength(6)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('can be used by everybody', async () => {
    const { container, text } = await open(all(film, page, '<!-- wp:embed /-->', wrap('html', '', '<p>x</p>'), wrap('shortcode', '', '[x]')))
    await within(text).findByDisplayValue('[x]')
    expect(await axe(container, { iframes: false })).toHaveNoViolations()
  })
})

describe('an address', () => {
  it('is a link in an app that gives no previews', async () => {
    const { text } = await open(page)
    expect(await within(text).findByRole('link', { name: 'https://example.com' })).toHaveAttribute('target', '_blank')
    expect(within(text).queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('that would run a script is no link, and nobody is asked about it', async () => {
    const previewEmbed = vi.fn(async () => PLAYER)
    const { text } = await open(embed('{"url":"javascript:alert(1)"}', 'wp-block-embed', 'javascript:alert(1)'), { previewEmbed })
    expect(await within(text).findByText('javascript:alert(1)')).toBeInTheDocument()
    expect(within(text).queryByRole('link')).toBeNull()
    expect(previewEmbed).not.toHaveBeenCalled()
  })

  it('shows its preview in a frame, and the text stays as it is', async () => {
    const { text, onChange } = await open(embed(`{"url":"${FILM}"}`, 'wp-block-embed', FILM), { previewEmbed: async () => PLAYER })
    const frame = await within(text).findByTitle('Preview: Embed')
    expect(frame).toHaveAttribute('src', 'https://www.youtube.com/embed/dQw4w9WgXcQ')
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin')
    expect(frame.closest('[inert]')).not.toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it.each([
    ['scripts of a service', '<blockquote>Hello</blockquote><script src="https://example.com/a.js"></script>'],
    ['a frame of the app itself', `<iframe src="${location.origin}/a"></iframe>`],
    ['a frame that could lead on to the app', '<iframe src="https://example.com/a"></iframe>'],
    ['another page of a service', '<iframe src="https://www.youtube.com/embed/../redirect?q=a"></iframe>'],
    ['a frame without a readable address', '<iframe src="https://["></iframe>'],
  ])('never gives %s the origin of the page', async (_, html) => {
    const { text } = await open(page, { previewEmbed: async () => ({ provider: 'Example', type: 'rich', html }) })
    expect(await within(text).findByTitle('Preview: Embed')).toHaveAttribute('sandbox', 'allow-scripts')
  })

  it('hears only from its own frame how high it is, and only up to a limit', async () => {
    const { text } = await open(page, { previewEmbed: async () => ({ provider: 'Example', type: 'rich', html: '<p>Hello</p>' }) })
    const frame = await within(text).findByTitle<HTMLIFrameElement>('Preview: Embed')
    const tell = (source: unknown, data: unknown) => act(() => { window.dispatchEvent(Object.assign(new Event('message'), { source, data })) })
    tell(window, 300)
    tell(frame.contentWindow, '300')
    expect(frame.style.blockSize).toBeFalsy()
    tell(frame.contentWindow, 300)
    expect(frame.style.blockSize).toBe('300px')
    tell(frame.contentWindow, 1e9)
    expect(frame.style.blockSize).toBe('768px')
  })

  it('that somebody corrects while the app still looks for the first one is the one that is saved', async () => {
    const waiting = new Map<string, (found: HostEmbed | null) => void>()
    const { text, last } = await open('<!-- wp:embed /-->', { previewEmbed: (url) => new Promise((resolve) => { waiting.set(url, resolve) }) })
    const field = await within(text).findByRole('textbox', { name: 'Address' })
    for (const value of ['https://example.com/a', 'https://example.com/b']) {
      fireEvent.change(field, { target: { value } })
      fireEvent.keyDown(field, { key: 'Enter' })
    }
    expect(within(text).getByRole('button', { name: 'Embed' })).toHaveAttribute('aria-busy', 'true')
    await act(async () => { waiting.get('https://example.com/a')!(PLAYER) })
    expect(last()).toBeUndefined()
    await act(async () => { waiting.get('https://example.com/b')!(null) })
    expect(last()).toBe(embed('{"url":"https://example.com/b"}', 'wp-block-embed', 'https://example.com/b'))
  })

  it('is asked for in an empty block, and saved with what the app says about it', async () => {
    const previewEmbed = vi.fn(async () => PLAYER)
    const { text, editor, last, onChange } = await open('<!-- wp:embed /-->', { previewEmbed })
    const field = await within(text).findByRole('textbox', { name: 'Address' })
    act(() => field.focus())
    fireEvent.change(field, { target: { value: 'not an address' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(await within(text).findByRole('alert')).toHaveTextContent('Enter the address of a page')
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: FILM } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(last()).toBe(film))
    expect(await within(text).findByTitle('Preview: YouTube')).toBeInTheDocument()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(previewEmbed).toHaveBeenCalledTimes(1)
    // The field is gone, and the keys go on in the text.
    expect(editor.view.hasFocus()).toBe(true)
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
  })

  it('is saved without an answer, too, and gets the rest with the next try', async () => {
    const previewEmbed = vi.fn<NonNullable<BlockEditorHost['previewEmbed']>>().mockRejectedValue(new Error('offline'))
    const { text, last } = await open('<!-- wp:embed /-->', { previewEmbed })
    fireEvent.change(await within(text).findByRole('textbox', { name: 'Address' }), { target: { value: FILM } })
    fireEvent.click(within(text).getByRole('button', { name: 'Embed' }))
    const again = await within(text).findByRole('button', { name: 'Try again' })
    expect(last()).toBe(embed(`{"url":"${FILM}","providerNameSlug":"youtube","responsive":true}`, 'wp-block-embed is-provider-youtube wp-block-embed-youtube', FILM))
    previewEmbed.mockResolvedValue(PLAYER)
    fireEvent.click(again)
    await waitFor(() => expect(last()).toContain('is-type-video'))
    expect(await within(text).findByTitle('Preview: YouTube')).toBeInTheDocument()
  })

  it('counts an empty answer as none', async () => {
    const { text, last } = await open('<!-- wp:embed /-->', { previewEmbed: async () => ({ provider: 'Animoto', type: 'video', html: '' }) })
    fireEvent.change(await within(text).findByRole('textbox', { name: 'Address' }), { target: { value: 'https://animoto.com/play/JzwsBn5FRVxS0qoqcBP5zA' } })
    fireEvent.click(within(text).getByRole('button', { name: 'Embed' }))
    expect(await within(text).findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(last()).toBe(embed(
      '{"url":"https://animoto.com/play/JzwsBn5FRVxS0qoqcBP5zA","providerNameSlug":"animoto","responsive":true}',
      'wp-block-embed is-provider-animoto wp-block-embed-animoto', 'https://animoto.com/play/JzwsBn5FRVxS0qoqcBP5zA',
    ))
  })

  it('without a preview can become a link', async () => {
    const { text, last } = await open(page, { previewEmbed: async () => null })
    fireEvent.click(await within(text).findByRole('button', { name: 'Make it a link' }))
    expect(last()).toBe(p('<a href="https://example.com">https://example.com</a>'))
  })

  it('with the shape of a film becomes a link as in WordPress', async () => {
    const { text, last } = await open(film, { previewEmbed: async () => null })
    fireEvent.click(await within(text).findByRole('button', { name: 'Make it a link' }))
    expect(last()).toBe(wrap('paragraph', '{"className":""}', `<p><a href="${FILM}">${FILM}</a></p>`))
  })

  it('can be changed from the toolbar, and own classes stay', async () => {
    const { select, last } = await open(film.replaceAll(SHAPE, `mine ${SHAPE}`), { previewEmbed: async (url) => (url === FILM ? PLAYER : null) })
    select()
    fireEvent.click(await screen.findByRole('button', { name: 'Change the address' }))
    const dialog = await screen.findByRole('dialog', { name: 'Change the address' })
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Address' }), { target: { value: 'https://example.com/' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(last()).toBe(embed('{"url":"https://example.com","className":"mine"}', 'wp-block-embed mine', 'https://example.com')))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is what somebody types first after adding the block', async () => {
    const { text, type, press } = await open('')
    type('/youtube')
    await screen.findByRole('option', { name: /YouTube/ })
    press('Enter')
    const field = await within(text).findByRole('textbox', { name: 'Address' })
    await waitFor(() => expect(field).toHaveFocus())
  })

  it('does not take the focus when a text opens', async () => {
    const { text, editor } = await open(all(p('One'), '<!-- wp:embed /-->'))
    await within(text).findByRole('textbox', { name: 'Address' })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve) }) })
    expect(editor.view.hasFocus()).toBe(true)
  })
})

describe('pasting', () => {
  it('an address into an empty line embeds it when the app knows it', async () => {
    const { paste, last } = await open('', { previewEmbed: async () => PLAYER })
    paste({ 'text/plain': FILM })
    await waitFor(() => expect(last()).toBe(film))
  })

  it.each<[string, BlockEditorHost]>([['does not know it', { previewEmbed: async () => null }], ['gives no previews', {}]])('an address stays a link when the app %s', async (_, host) => {
    const { paste, last } = await open('', host)
    paste({ 'text/plain': 'https://example.com/a' })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve) }) })
    expect(last()).toBe(p('<a href="https://example.com/a">https://example.com/a</a>'))
  })

  it('an address whose line somebody writes on in stays a link', async () => {
    let answer!: (found: HostEmbed) => void
    const { paste, type, last } = await open('', { previewEmbed: () => new Promise((resolve) => { answer = resolve }) })
    paste({ 'text/plain': FILM })
    type(' and more')
    await act(async () => { answer(PLAYER) })
    expect(last()).toBe(p(`<a href="${FILM}">${FILM}</a> and more`))
  })

  it('an address lands in its line, also when that has moved', async () => {
    let answer!: (found: HostEmbed) => void
    const { editor, paste, last } = await open('', { previewEmbed: () => new Promise((resolve) => { answer = resolve }) })
    paste({ 'text/plain': FILM })
    act(() => {
      const { schema, tr, doc } = editor.state
      const line = doc.firstChild!
      editor.view.dispatch(tr.insert(0, line.type.create(null, line.firstChild!.type.create(null, schema.text('Above')))))
    })
    await act(async () => { answer(PLAYER) })
    expect(last()).toBe(all(p('Above'), film))
  })

  it('a frame embeds what it shows', async () => {
    const { paste, last } = await open('')
    paste({ 'text/html': '<iframe src="https://example.com/a" width="4" height="3"></iframe>' })
    expect(last()).toBe(embed('{"url":"https://example.com/a"}', 'wp-block-embed', 'https://example.com/a'))
  })
})

describe('an embed in a text', () => {
  it('becomes a link in the paragraph above it with Delete', async () => {
    const { go, press, last, editor } = await open(all(p('Before'), page, p('After')))
    go('Before')
    press('Delete')
    expect(last()).toBe(all(p('Before<a href="https://example.com">https://example.com</a>'), p('After')))
    expect(editor.state.selection.$from.parentOffset).toBe('Before'.length)
  })

  it('with a caption is only selected by Delete', async () => {
    const { go, press, onChange, editor } = await open(all(p('Before'), embed('{"url":"https://example.com"}', 'wp-block-embed', 'https://example.com', '<figcaption class="wp-element-caption">Mine</figcaption>')))
    go('Before')
    press('Delete')
    expect(onChange).not.toHaveBeenCalled()
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
  })

  it('gives up its shape and takes it again', async () => {
    const { text, select, last } = await open(film, { previewEmbed: async () => PLAYER })
    await within(text).findByTitle('Preview: YouTube')
    select()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const shape = await screen.findByRole('switch', { name: 'Keep its shape on small screens' })
    fireEvent.click(shape)
    expect(last()).toBe(embed(
      `{"url":"${FILM}","type":"video","providerNameSlug":"youtube","allowResponsive":false,"responsive":true,"className":""}`,
      'wp-block-embed is-type-video is-provider-youtube wp-block-embed-youtube', FILM,
    ))
    fireEvent.click(shape)
    expect(last()).toBe(film)
  })

  it.each<[string, BlockEditorHost]>([
    ['gives no previews', {}],
    ['answers only later', { previewEmbed: vi.fn(async () => PLAYER).mockRejectedValueOnce(new Error('offline')) }],
  ])('takes its shape again when the app %s', async (_, host) => {
    const { select, last, text } = await open(film, host)
    if (host.previewEmbed) await within(text).findByRole('button', { name: 'Try again' })
    select()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const shape = await screen.findByRole('switch', { name: 'Keep its shape on small screens' })
    fireEvent.click(shape)
    expect(last()).toContain('"className":""')
    fireEvent.click(shape)
    await waitFor(() => expect(last()).toBe(film))
  })

  it('asks for a shape that it never had', async () => {
    const flat = film.replace(`,"className":"${SHAPE}"`, '').replace(` ${SHAPE}`, '').replace('"responsive"', '"allowResponsive":false,"responsive"')
    const previewEmbed = vi.fn(async () => PLAYER).mockRejectedValueOnce(new Error('offline'))
    const { select, last, text } = await open(flat, { previewEmbed })
    await within(text).findByRole('button', { name: 'Try again' })
    select()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('switch', { name: 'Keep its shape on small screens' }))
    await waitFor(() => expect(last()).toBe(film))
  })
})

describe('HTML', () => {
  const parts = '<style data-wp-block-html="css">\nb{color:red}\n</style>\n\n<script data-wp-block-html="js">\nconsole.log(1)\n</script>\n\n<b>hi</b> & x'

  it('is shown in a frame in which no script runs', async () => {
    const { text, select } = await open(wrap('html', '', parts))
    const frame = await within(text).findByTitle('Preview: HTML')
    select()
    expect(frame.closest('[inert]')).not.toBeNull()
    expect(frame.getAttribute('sandbox')).not.toContain('allow-scripts')
    // What stands before it loads nothing, and what comes later cannot take that back.
    expect(frame.getAttribute('srcdoc')).toMatch(/^<meta http-equiv="Content-Security-Policy" content="default-src 'none';/)
    expect(frame.getAttribute('srcdoc')).toContain('<b>hi</b> & x')
    expect(within(text).getByText('Scripts, frames and what comes from another address are only on the page, and not here.')).toBeInTheDocument()
  })

  it('is edited as HTML, CSS and JavaScript', async () => {
    const { text, last } = await open('<!-- wp:html /-->')
    fireEvent.click(await within(text).findByRole('button', { name: 'Edit the code' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit the code' })
    const fill = (name: string, value: string) => fireEvent.change(within(dialog).getByRole('textbox', { name }), { target: { value } })
    fill('HTML', '<b>hi</b> & x')
    fill('CSS', 'b{color:red}')
    fill('JavaScript', 'console.log(1)')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
    expect(last()).toBe(wrap('html', '', parts))
  })

  it.each([
    ['all three', parts, { html: '<b>hi</b> & x', css: 'b{color:red}', javascript: 'console.log(1)' }],
    ['only a style', '<style data-wp-block-html="css">\na\n</style>', { html: '', css: 'a', javascript: '' }],
    ['a style of somebody else', '<style>a</style><p>x</p>', { html: '<style>a</style><p>x</p>', css: '', javascript: '' }],
    ['parts that would come back in another way', '<style data-wp-block-html="css">\n\n</style>\n\nx', { html: '<style data-wp-block-html="css">\n\n</style>\n\nx', css: '', javascript: '' }],
  ])('has %s', (_, content, expected) => {
    expect(splitCode(content)).toEqual(expected)
    expect(joinCode(splitCode(content))).toBe(content)
  })
})

describe('a shortcode', () => {
  it('is saved with every letter, and comes back in one step', async () => {
    const { text, last, press } = await open(wrap('shortcode', '', '[x]'))
    const field = await within(text).findByRole('textbox', { name: 'Shortcode' })
    fireEvent.change(field, { target: { value: '[x ]' } })
    expect(last()).toBe(wrap('shortcode', '', '[x ]'))
    fireEvent.change(field, { target: { value: '[x a]' } })
    expect(last()).toBe(wrap('shortcode', '', '[x a]'))
    press('z', { ctrlKey: true })
    expect(last()).toBe(wrap('shortcode', '', '[x]'))
    await waitFor(() => expect(field).toHaveValue('[x]'))
  })

  it('comes back with the key for undo in its field, too', async () => {
    const { text, last } = await open(wrap('shortcode', '', '[x]'))
    const field = await within(text).findByRole('textbox', { name: 'Shortcode' })
    fireEvent.change(field, { target: { value: '[x a]' } })
    fireEvent.keyDown(field, { key: 'z', ctrlKey: true })
    expect(last()).toBe(wrap('shortcode', '', '[x]'))
    expect(field).toHaveValue('[x]')
    fireEvent.keyDown(field, { key: 'y', ctrlKey: true })
    expect(last()).toBe(wrap('shortcode', '', '[x a]'))
    await waitFor(() => expect(field).toHaveValue('[x a]'))
  })
})

describe('what is saved about an address', () => {
  it.each([
    ['https://example.com/', 'https://example.com/'],
    ['example.com/a/', 'https://example.com/a/'],
    ['https://x.com/a/status/1', 'https://twitter.com/a/status/1'],
    ['https://box.com/a', 'https://box.com/a'],
    ['mailto:me@example.com', null],
    ['/page', null],
    ['two words', null],
  ])('%s', (typed, saved) => {
    expect(embedAddress(typed)).toBe(saved)
  })

  it.each([
    ['a wide player', 'https://open.spotify.com/track/1', { provider: 'Spotify', type: 'rich', html: '<iframe width="456" height="152"></iframe>' }, { type: 'rich', providerNameSlug: 'spotify', responsive: true, className: 'wp-embed-aspect-21-9 wp-has-aspect-ratio' }],
    ['a player as wide as the page', 'https://open.spotify.com/track/1', { provider: 'Spotify', type: 'rich', html: '<iframe width="100%" height="152"></iframe>' }, { type: 'rich', providerNameSlug: 'spotify', responsive: true, className: 'wp-embed-aspect-21-9 wp-has-aspect-ratio' }],
    ['another site', 'https://example.com/a', { provider: 'My Site.org', type: 'wp-embed', html: '<iframe width="16" height="9"></iframe>' }, { type: 'wp-embed', providerNameSlug: 'my-site-org' }],
    ['a site that wants other classes', 'https://example.com/a', { provider: 'Example', type: 'video fixed inset-0', html: '' }, { type: 'video-fixed-inset-0', providerNameSlug: 'example' }],
    ['a service at another address', 'https://example.com/a', { provider: 'Dailymotion', type: 'video', html: '<iframe width="500" height="281"></iframe>' }, { type: 'video', providerNameSlug: 'dailymotion', responsive: true, className: SHAPE }],
    ['a site that only sounds like a service', 'https://notyoutube.com/a', null, {}],
  ])('for %s', (_, url, found, expected) => {
    expect(valuesFor(url, found)).toEqual({ url, ...expected })
  })

  // What WordPress saved for a page of each service. The size of a frame is one with the shape that it had.
  it.each<[slug: string, title: string, typed: string, found: HostEmbed | null, saved: string]>([
    ['twitter', 'X (Twitter)', 'https://twitter.com/jack/status/20', { provider: 'X', type: 'rich', html: '<p>a</p>' }, '{"url":"https://twitter.com/jack/status/20","type":"rich","providerNameSlug":"x","responsive":true}'],
    ['youtube', 'YouTube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', { provider: 'YouTube', type: 'video', html: '<iframe width="500" height="281"></iframe>' }, '{"url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ","type":"video","providerNameSlug":"youtube","responsive":true,"className":"wp-embed-aspect-16-9 wp-has-aspect-ratio"}'],
    ['facebook', 'Facebook', 'https://www.facebook.com/20531316728/posts/10154009990506729/', null, '{"url":"https://www.facebook.com/20531316728/posts/10154009990506729","providerNameSlug":"facebook","responsive":true,"previewable":false}'],
    ['instagram', 'Instagram', 'https://www.instagram.com/p/fA9uwTtkSN/', null, '{"url":"https://www.instagram.com/p/fA9uwTtkSN","providerNameSlug":"instagram","responsive":true}'],
    ['wordpress', 'WordPress', 'https://wordpress.org/news/2024/11/rollins/', { provider: 'WordPress News', type: 'wp-embed', html: '<p>a</p>' }, '{"url":"https://wordpress.org/news/2024/11/rollins/","type":"wp-embed","providerNameSlug":"wordpress-news"}'],
    ['soundcloud', 'SoundCloud', 'https://soundcloud.com/forss/flickermood', { provider: 'SoundCloud', type: 'rich', html: '<p>a</p>' }, '{"url":"https://soundcloud.com/forss/flickermood","type":"rich","providerNameSlug":"soundcloud","responsive":true}'],
    ['spotify', 'Spotify', 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', { provider: 'Spotify', type: 'rich', html: '<iframe width="100%" height="152"></iframe>' }, '{"url":"https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC","type":"rich","providerNameSlug":"spotify","responsive":true,"className":"wp-embed-aspect-21-9 wp-has-aspect-ratio"}'],
    ['flickr', 'Flickr', 'https://www.flickr.com/photos/bees/2362225867/', { provider: 'Flickr', type: 'photo', html: '<p>a</p>' }, '{"url":"https://www.flickr.com/photos/bees/2362225867/","type":"photo","providerNameSlug":"flickr","responsive":true}'],
    ['vimeo', 'Vimeo', 'https://vimeo.com/22439234', { provider: 'Vimeo', type: 'video', html: '<iframe width="500" height="281"></iframe>' }, '{"url":"https://vimeo.com/22439234","type":"video","providerNameSlug":"vimeo","responsive":true,"className":"wp-embed-aspect-16-9 wp-has-aspect-ratio"}'],
    ['animoto', 'Animoto', 'https://animoto.com/play/JzwsBn5FRVxS0qoqcBP5zA/', null, '{"url":"https://animoto.com/play/JzwsBn5FRVxS0qoqcBP5zA","providerNameSlug":"animoto","responsive":true}'],
    ['cloudup', 'Cloudup', 'https://cloudup.com/iKbkPVXhnxz/', null, '{"url":"https://cloudup.com/iKbkPVXhnxz","providerNameSlug":"cloudup","responsive":true}'],
    ['collegehumor', 'CollegeHumor', 'https://www.collegehumor.com/video/3922232/prank-war-7-the-half-million-dollar-shot/', null, '{"url":"https://www.collegehumor.com/video/3922232/prank-war-7-the-half-million-dollar-shot","providerNameSlug":"collegehumor","responsive":true}'],
    ['crowdsignal', 'Crowdsignal', 'https://poll.fm/10000000', { provider: 'Crowdsignal', type: 'rich', html: '<p>a</p>' }, '{"url":"https://poll.fm/10000000","type":"rich","providerNameSlug":"crowdsignal","responsive":true}'],
    ['dailymotion', 'Dailymotion', 'https://www.dailymotion.com/video/x2jvvep', { provider: 'Dailymotion', type: 'video', html: '<iframe width="500" height="281"></iframe>' }, '{"url":"https://www.dailymotion.com/video/x2jvvep","type":"video","providerNameSlug":"dailymotion","responsive":true,"className":"wp-embed-aspect-16-9 wp-has-aspect-ratio"}'],
    ['issuu', 'Issuu', 'https://issuu.com/iscience/docs/issue23', { provider: 'Issuu', type: 'rich', html: '<p>a</p>' }, '{"url":"https://issuu.com/iscience/docs/issue23","type":"rich","providerNameSlug":"issuu","responsive":true}'],
    ['kickstarter', 'Kickstarter', 'https://www.kickstarter.com/projects/ryangrepper/coolest-cooler-21st-century-cooler-thats-actually/', null, '{"url":"https://www.kickstarter.com/projects/ryangrepper/coolest-cooler-21st-century-cooler-thats-actually","providerNameSlug":"kickstarter","responsive":true}'],
    ['mixcloud', 'Mixcloud', 'https://www.mixcloud.com/spartacus/party-time/', { provider: 'Mixcloud', type: 'rich', html: '<iframe width="100%" height="152"></iframe>' }, '{"url":"https://www.mixcloud.com/spartacus/party-time/","type":"rich","providerNameSlug":"mixcloud","responsive":true,"className":"wp-embed-aspect-21-9 wp-has-aspect-ratio"}'],
    ['pocket-casts', 'Pocket Casts', 'https://pca.st/0kM8', { provider: 'Pocket Casts', type: 'rich', html: '<p>a</p>' }, '{"url":"https://pca.st/0kM8","type":"rich","providerNameSlug":"pocket-casts","responsive":true}'],
    ['reddit', 'Reddit', 'https://www.reddit.com/r/AskReddit/comments/3g1jfi/buttons/', { provider: 'Reddit', type: 'rich', html: '<p>a</p>' }, '{"url":"https://www.reddit.com/r/AskReddit/comments/3g1jfi/buttons/","type":"rich","providerNameSlug":"reddit","responsive":true}'],
    ['reverbnation', 'ReverbNation', 'https://www.reverbnation.com/enation/song/16618441-ordinary-heart', { provider: 'ReverbNation Embed', type: 'rich', html: '<p>a</p>' }, '{"url":"https://www.reverbnation.com/enation/song/16618441-ordinary-heart","type":"rich","providerNameSlug":"reverbnation-embed","responsive":true}'],
    ['scribd', 'Scribd', 'https://www.scribd.com/document/110799637/Synthesis-of-Knowledge-Effects-of-Fire-and-Thinning-Treatments-on-Understory-Vegetation-in-Dry-U-S-Forests', { provider: 'Scribd', type: 'rich', html: '<p>a</p>' }, '{"url":"https://www.scribd.com/document/110799637/Synthesis-of-Knowledge-Effects-of-Fire-and-Thinning-Treatments-on-Understory-Vegetation-in-Dry-U-S-Forests","type":"rich","providerNameSlug":"scribd","responsive":true}'],
    ['smugmug', 'SmugMug', 'https://fotoeffects.smugmug.com/Daily-shots-for-the-dailies/Dailies/6928550_9gMRmv/476011624_EhWjz', { provider: 'SmugMug', type: 'photo', html: '<p>a</p>' }, '{"url":"https://fotoeffects.smugmug.com/Daily-shots-for-the-dailies/Dailies/6928550_9gMRmv/476011624_EhWjz","type":"photo","providerNameSlug":"smugmug","responsive":true,"previewable":false}'],
    ['speaker-deck', 'Speaker Deck', 'https://speakerdeck.com/addyosmani/css-performance-tooling', { provider: 'Speaker Deck', type: 'rich', html: '<iframe width="500" height="281"></iframe>' }, '{"url":"https://speakerdeck.com/addyosmani/css-performance-tooling","type":"rich","providerNameSlug":"speaker-deck","responsive":true,"className":"wp-embed-aspect-16-9 wp-has-aspect-ratio"}'],
    ['tiktok', 'TikTok', 'https://www.tiktok.com/@scout2015/video/6718335390845095173', { provider: 'TikTok', type: 'video', html: '<iframe width="325" height="578"></iframe>' }, '{"url":"https://www.tiktok.com/@scout2015/video/6718335390845095173","type":"video","providerNameSlug":"tiktok","responsive":true,"className":"wp-embed-aspect-9-16 wp-has-aspect-ratio"}'],
    ['ted', 'TED', 'https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity', { provider: 'TED', type: 'video', html: '<iframe width="500" height="281"></iframe>' }, '{"url":"https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity","type":"video","providerNameSlug":"ted","responsive":true,"className":"wp-embed-aspect-16-9 wp-has-aspect-ratio"}'],
    ['tumblr', 'Tumblr', 'https://yahoo.tumblr.com/post/50902274591/', null, '{"url":"https://yahoo.tumblr.com/post/50902274591","providerNameSlug":"tumblr","responsive":true}'],
    ['videopress', 'VideoPress', 'https://videopress.com/v/kUJmAcSf', { provider: 'VideoPress', type: 'video', html: '<iframe width="500" height="281"></iframe>' }, '{"url":"https://videopress.com/v/kUJmAcSf","type":"video","providerNameSlug":"videopress","responsive":true,"className":"wp-embed-aspect-16-9 wp-has-aspect-ratio"}'],
    ['wordpress-tv', 'WordPress.tv', 'https://wordpress.tv/2015/08/18/billie/', { provider: 'WordPress.tv Embed', type: 'video', html: '<iframe width="500" height="281"></iframe>' }, '{"url":"https://wordpress.tv/2015/08/18/billie/","type":"video","providerNameSlug":"wordpress-tv-embed","responsive":true,"className":"wp-embed-aspect-16-9 wp-has-aspect-ratio"}'],
    ['amazon-kindle', 'Amazon Kindle', 'https://www.amazon.com/dp/B00DPM7TIG', { provider: 'Amazon', type: 'rich', html: '<p>a</p>' }, '{"url":"https://www.amazon.com/dp/B00DPM7TIG","type":"rich","providerNameSlug":"amazon"}'],
    ['pinterest', 'Pinterest', 'https://www.pinterest.com/pin/99360735500167749/', { provider: 'Pinterest', type: 'rich', html: '<p>a</p>' }, '{"url":"https://www.pinterest.com/pin/99360735500167749/","type":"rich","providerNameSlug":"pinterest"}'],
    ['wolfram-cloud', 'Wolfram', 'https://www.wolframcloud.com/obj/evelyns/Published/Life.nb', null, '{"url":"https://www.wolframcloud.com/obj/evelyns/Published/Life.nb","providerNameSlug":"wolfram-cloud","responsive":true}'],
    ['bluesky', 'Bluesky', 'https://bsky.app/profile/bsky.app/post/3l6oveex3ii2l', { provider: 'Bluesky Social', type: 'rich', html: '<p>a</p>' }, '{"url":"https://bsky.app/profile/bsky.app/post/3l6oveex3ii2l","type":"rich","providerNameSlug":"bluesky-social"}'],
  ])('for %s', (slug, title, typed, found, saved) => {
    const entry = SERVICES.find((service) => service.slug === slug)!
    // The first block of each kind is made with the entry, and the second one with the block for all of them.
    const values = valuesFor(typed, found, embedServices.get(slug))
    expect(writeBlocks([closeBlock(embedType, { values, fields: { caption: '' }, children: [] })])).toContain(`<!-- wp:embed ${saved} -->`)
    if (!entry.isHidden) expect(valuesFor(typed, found)).toEqual(values)
    expect(serviceIn(values)?.title).toBe(title)
  })

  it('is offered for each service that WordPress has in its list', () => {
    const { choices } = embedBlocks()[0]!
    expect(choices).toHaveLength(30)
    expect(choices.map(({ key }) => key)).not.toContain('facebook')
    expect(choices.find(({ key }) => key === 'smugmug')?.values).toEqual({ providerNameSlug: 'smugmug', responsive: true, previewable: false })
    expect(choices.filter(({ matches }) => matches?.({ providerNameSlug: 'x' })).map(({ key }) => key)).toEqual(['twitter'])
  })

  it.each(['https://www.facebook.com/20531316728/posts/10154009990506729', 'https://www.instagram.com/p/fA9uwTtkSN', 'https://www.collegehumor.com/video/3922232/prank-war-7-the-half-million-dollar-shot'])('for %s without the entry of its service', (url) => {
    expect(valuesFor(url, null)).toEqual({ url })
  })

  it('keeps the service of an entry only for the address that it was made with', () => {
    const url = 'https://www.facebook.com/20531316728/posts/10154009990506729'
    const before = valuesFor(url, null, embedServices.get('facebook'))
    expect(valuesFor(url, null, before)).toEqual(before)
    expect(valuesFor('https://example.com/a', null, before)).toEqual({ url: 'https://example.com/a' })
  })

  it.each([
    ['https://example.com/', null, 'https://example.com'],
    ['https://example.com/a/', null, 'https://example.com/a'],
    ['https://example.com/a?b=c/', null, 'https://example.com/a?b=c/'],
    ['https://example.com/a/', { provider: 'Example', type: 'rich', html: '<p>a</p>' }, 'https://example.com/a/'],
  ])('%s keeps the slash at its end only with an answer', (typed, found, saved) => {
    expect(valuesFor(typed, found).url).toBe(saved)
  })

  it.each([
    ['1600', '900', '16-9'],
    ['200', '113', '16-9'],
    ['640', '480', '4-3'],
    ['300', '300', '1-1'],
    ['600', '300', '18-9'],
    ['600', '400', null],
    ['300', '600', '1-2'],
    ['100%', '152', '21-9'],
    ['100%', '400', '21-9'],
    ['100%', '', null],
  ])('a frame of %s to %s', (width, height, shape) => {
    expect(shapeOf(`<iframe width="${width}" height="${height}"></iframe>`)).toBe(shape === null ? '' : `wp-embed-aspect-${shape} wp-has-aspect-ratio`)
  })
})

describe('turning into another block', () => {
  const turn = (content: string, name: string, count = 1): string | null => {
    const [block] = readBlocks(content)
    const known = embedBlocks().find(({ type }) => type.name === block!.name)!
    const made = known.turnsInto![name]!(block!, count)
    return made && writeBlocks(made.flatMap((one, index) => (index > 0 ? [{ name: null, attributes: {}, parts: ['\n\n'], children: [] }, one] : [one])))
  }
  const html = wrap('html', '', '<p>x</p>')

  it.each([
    ['core/code', wrap('code', '', '<pre class="wp-block-code"><code>&lt;p>x&lt;/p></code></pre>')],
    ['core/columns', wrap('columns', '', `<div class="wp-block-columns">${wrap('column', '{"width":"100%"}', `<div class="wp-block-column" style="flex-basis:100%">${html}</div>`)}</div>`)],
    ['core/details', wrap('details', '', `<details class="wp-block-details"><summary></summary>${html}</details>`)],
    ['core/group', wrap('group', '{"layout":{"type":"constrained"}}', `<div class="wp-block-group">${html}</div>`)],
  ])('makes %s of HTML', (name, expected) => {
    expect(turn(html, name)).toBe(expected)
  })

  it('shows the blocks in HTML in the code, too', () => {
    expect(turn(wrap('html', '', '<!-- wp:more /-->'), 'core/code')).toBe(wrap('code', '', '<pre class="wp-block-code"><code>&lt;!-- wp:more /--></code></pre>'))
  })

  it('makes a link of an embed, with its caption behind it', () => {
    const link = `<a href="${FILM}">${FILM}</a>`
    expect(turn(film, 'core/paragraph')).toBe(wrap('paragraph', '{"className":""}', `<p>${link}</p>`))
    expect(turn(film.replace('</div>', '</div><figcaption class="wp-element-caption">A <strong>cap</strong></figcaption>'), 'core/paragraph'))
      .toBe(wrap('paragraph', '{"className":""}', `<p>${link}<br>A <strong>cap</strong></p>`))
    const content = embed('{"url":"https://example.com/a?b=1\\u0026c=2"}', 'wp-block-embed', 'https://example.com/a?b=1&amp;c=2')
    expect(turn(content, 'core/paragraph')).toBe(p('<a href="https://example.com/a?b=1&amp;c=2">https://example.com/a?b=1&amp;c=2</a>'))
    expect(turn('<!-- wp:embed /-->', 'core/paragraph')).toBeNull()
  })

  it('makes a quote only of several, and a link only of one', () => {
    expect(turn(film, 'core/paragraph', 2)).toBeNull()
    for (const content of [film, html, wrap('shortcode', '', '[x]')]) {
      expect(turn(content, 'core/quote')).toBeNull()
      expect(turn(content, 'core/quote', 2)).toBe(wrap('quote', '', `<blockquote class="wp-block-quote">${content}</blockquote>`))
    }
  })
})
