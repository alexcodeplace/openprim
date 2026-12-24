// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readBlocks, writeBlocks, type Block } from '@openprim/blocks'
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { nodeName } from '../../document/names'
import { BlockEditor } from '../../editor/BlockEditor'
import { textBlocks } from '../../text'
import type { BlockEditorHost, BlockEditorProps, HostLink, HostRecord } from '../../types'
import { siteBlocks } from './index'
import { SERVICES } from './services'

const marker = (name: string, attributes = '') => `<!-- wp:${name} ${attributes && `${attributes} `}/-->`
const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const all = (...blocks: string[]) => blocks.join('\n\n')
const profiles = (...links: string[]) => wrap('social-links', '', `<ul class="wp-block-social-links">${all(...links)}</ul>`)
const menu = (...items: string[]) => wrap('navigation', '', all(...items))
const A = marker('navigation-link', '{"label":"A","url":"https://example.com/a","kind":"custom"}')
const BLOCKS = [...textBlocks(), ...siteBlocks()]

async function open(content: string, host: BlockEditorHost = {}, props: Partial<BlockEditorProps> = {}) {
  const onChange = vi.fn<(content: string) => void>()
  const previewBlock = vi.fn(async ({ name }: Block) => `<p>Page of ${name ?? ''}</p>`)
  const answers = { previewBlock, ...host }
  function Field() {
    const [value, setValue] = useState(content)
    return (
      <BlockEditor
        aria-label="Text"
        blocks={BLOCKS}
        host={answers}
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
  const find = (is: (node: Editor['state']['doc']) => boolean) => {
    let found = -1
    editor.state.doc.descendants((node, position) => { if (found < 0 && is(node)) found = position })
    if (found < 0) throw new Error('Not in the text')
    return found
  }
  /** Puts the cursor behind these words. */
  const go = (words: string) => act(() => {
    const at = find((node) => node.isText && node.text === words) + words.length
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)))
  })
  /** Selects the first block with this name. */
  const select = (name: string) => act(() => {
    const at = find((node) => node.type.name === nodeName(`core/${name}`))
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)))
  })
  const press = (key: string, more: object = {}) => fireEvent.keyDown(text, { key, ...more })
  const type = (words: string) => {
    for (const letter of words) act(() => {
      const { view, state } = editor
      const { from, to } = state.selection
      if (!view.someProp('handleTextInput', (use) => use(view, from, to, letter, () => state.tr.insertText(letter, from, to)))) view.dispatch(state.tr.insertText(letter, from, to))
    })
  }
  return { onChange, previewBlock, text, editor, go, select, press, type, container, last: () => onChange.mock.lastCall?.[0] ?? '' }
}

/** What the first block in the first block of the text says. */
const firstItem = (content: string) => readBlocks(content)[0]!.children[0]!.attributes

describe('the blocks about the site', () => {
  it('open everything that is saved, without a change', async () => {
    const names = siteBlocks().map(({ type }) => type.name.replace('core/', ''))
      .filter((name) => !['social-links', 'social-link', 'navigation-link', 'navigation-submenu', 'home-link', 'widget-group'].includes(name))
    const content = all(
      ...names.map((name) => marker(name)),
      profiles(marker('social-link', '{"url":"https://example.com","service":"wordpress"}')),
      menu(A, wrap('navigation-submenu', '{"label":"B"}', marker('navigation-link', '{"label":"C"}')), marker('home-link', '{"label":"Home"}')),
      wrap('widget-group', '', '<h2 class="widget-title"></h2><div class="wp-widget-group__inner-blocks"></div>'),
    )
    const { text, onChange } = await open(content)
    expect(text.querySelector('[data-closed]')).toBeNull()
    expect(text.querySelectorAll('[data-block]').length).toBeGreaterThanOrEqual(30)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('show what the app says about them, and ask again after a change', async () => {
    const { text, select, previewBlock, last } = await open(marker('archives'))
    expect(await within(text).findByText('Page of core/archives')).toBeInTheDocument()
    select('archives')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Show the number of posts' }))
    expect(last()).toBe(marker('archives', '{"showPostCounts":true}'))
    await waitFor(() => expect(previewBlock.mock.lastCall?.[0].attributes).toEqual({ showPostCounts: true }))
    fireEvent.click(screen.getByRole('switch', { name: 'Show the number of posts' }))
    expect(last()).toBe(marker('archives'))
  })

  it('are offered when the app fills them, but not those that only come with a text', async () => {
    await open('')
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    const titles = (await screen.findAllByRole('option')).map((option) => option.textContent ?? '')
    for (const title of ['Archives', 'Calendar', 'Tag cloud', 'Latest posts', 'Feed', 'Search', 'Social links', 'Menu', 'Site title', 'Avatar']) {
      expect(titles.some((shown) => shown.startsWith(title))).toBe(true)
    }
    for (const title of ['Synced pattern', 'Template part', 'Old widget', 'Menu link', 'Social link', 'Page in a list']) {
      expect(titles.filter((shown) => shown.startsWith(title) && !shown.startsWith('Social links'))).toEqual([])
    }
  })

  it('are not offered when the app fills none', async () => {
    const { type } = await open('', {}, { host: {} })
    type('/calendar')
    expect(screen.queryByRole('option')).toBeNull()
  })

  it.each([
    ['search', marker('search', '{"label":"Search","buttonText":"Search"}')],
    ['page list', marker('page-list')],
    ['tags', marker('categories', '{"taxonomy":"post_tag"}')],
    ['menu', menu(marker('navigation-link'))],
    ['social links', profiles(marker('social-link', '{"service":"chain"}'))],
  ])('make a new one from "%s"', async (words, saved) => {
    const { type, press, last } = await open('')
    type(`/${words}`)
    await screen.findAllByRole('option')
    press('Enter')
    expect(last()).toBe(saved)
  })

  it('have no problem that a tool can find', async () => {
    const { container, text } = await open(all(marker('archives'), marker('search', '{"label":"Search","buttonText":"Go"}'), menu(A), profiles(marker('social-link', '{"service":"mail"}'))))
    await within(text).findByText('Page of core/archives')
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('a menu', () => {
  it('gets another link with Enter', async () => {
    const { go, press, type, last } = await open(menu(A))
    go('A')
    press('Enter')
    type('B')
    expect(readBlocks(last())[0]!.children.map(({ attributes }) => attributes.label)).toEqual(['A', 'B'])
    expect(readBlocks(last())[0]!.children[1]!.name).toBe('core/navigation-link')
  })

  it('takes the page that somebody finds, with its title for a link without words', async () => {
    const findLinks = async () => [{ url: '/about', title: 'About us', id: 7, kind: 'Page' }]
    const { last } = await open(menu(marker('navigation-link')), { findLinks })
    fireEvent.click(await screen.findByRole('button', { name: 'No address yet' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Address' }), { target: { value: 'about' } })
    fireEvent.click(await screen.findByRole('option', { name: /About us/ }))
    expect(last()).toBe(menu(marker('navigation-link', '{"label":"About us","type":"page","id":7,"url":"/about","kind":"post-type"}')))
    expect(screen.queryByRole('combobox', { name: 'Address' })).toBeNull()
  })

  it('opens the address of a link with a key, and takes no text that is none', async () => {
    const { go, press, last, onChange } = await open(menu(marker('navigation-link', '{"label":"A","url":"/a","type":"page","id":3,"kind":"post-type"}')))
    go('A')
    press('k', { ctrlKey: true })
    const field = await screen.findByRole('textbox', { name: 'Address' })
    fireEvent.change(field, { target: { value: 'not an address' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.getByText('This is not a complete address.')).toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: 'javascript:alert(1)' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: 'example.com/b' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    // What the content said about the page does not fit another address.
    expect(firstItem(last())).toEqual({ label: 'A', url: 'https://example.com/b', kind: 'custom' })
  })

  it('saves an address while somebody types it, and knows its page again after Escape', async () => {
    const content = menu(marker('navigation-link', '{"label":"A","url":"/a","type":"page","id":3,"kind":"post-type"}'))
    const { go, press, last } = await open(content)
    go('A')
    press('k', { ctrlKey: true })
    const field = await screen.findByRole('textbox', { name: 'Address' })
    fireEvent.change(field, { target: { value: 'example.co' } })
    expect(firstItem(last())).toEqual({ label: 'A', url: 'https://example.co', kind: 'custom' })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(last()).toBe(content)
    expect(screen.queryByRole('textbox', { name: 'Address' })).toBeNull()
  })

  it('does not take a script that the app offers as a page', async () => {
    const findLinks = async () => [{ url: 'javascript:alert(1)', title: 'About us' }, { url: 'sms:123', title: 'About text' }]
    const { last } = await open(menu(marker('navigation-link')), { findLinks })
    fireEvent.click(await screen.findByRole('button', { name: 'No address yet' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Address' }), { target: { value: 'about' } })
    const other = await screen.findByRole('option', { name: /About text/ })
    expect(screen.queryByRole('option', { name: /About us/ })).toBeNull()
    fireEvent.click(other)
    expect(firstItem(last())).toMatchObject({ label: 'About text', url: 'sms:123' })
  })

  it('takes a typed address while the app has no answer yet', async () => {
    const findLinks = vi.fn(() => new Promise<HostLink[]>(() => undefined))
    const { last } = await open(menu(marker('navigation-link', '{"label":"B"}')), { findLinks })
    fireEvent.click(await screen.findByRole('button', { name: 'No address yet' }))
    const field = screen.getByRole('combobox', { name: 'Address' })
    fireEvent.change(field, { target: { value: 'example.com/b' } })
    await waitFor(() => expect(findLinks).toHaveBeenCalled())
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(last()).toBe(menu(marker('navigation-link', '{"label":"B","url":"https://example.com/b","kind":"custom"}')))
  })

  it('puts a late answer into the link that asked, also when that one has moved', async () => {
    let answer: (links: HostLink[]) => void = () => undefined
    const findLinks = vi.fn(() => new Promise<HostLink[]>((resolve) => { answer = resolve }))
    const { editor, last } = await open(menu(A, marker('navigation-link', '{"label":"B"}')), { findLinks })
    fireEvent.click(await screen.findByRole('button', { name: 'No address yet' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Address' }), { target: { value: 'late' } })
    await waitFor(() => expect(findLinks).toHaveBeenCalled())
    act(() => {
      const { doc, tr } = editor.state
      const first = doc.firstChild!.firstChild!.firstChild!
      // Behind the beginnings of the menu and of what holds its links.
      editor.view.dispatch(tr.insert(2, first))
    })
    await act(async () => answer([{ url: '/late', title: 'Late' }]))
    fireEvent.click(await screen.findByRole('option', { name: /Late/ }))
    expect(readBlocks(last())[0]!.children.map(({ attributes }) => [attributes.label, attributes.url])).toEqual([
      ['A', 'https://example.com/a'], ['A', 'https://example.com/a'], ['B', '/late'],
    ])
  })

  it('gets links below others with the keys, and gives them back', async () => {
    const B = '{"label":"B","kind":"custom"}'
    const { go, press, type, last } = await open(menu(A, marker('navigation-submenu', B)))
    go('B')
    press('Enter')
    type('C')
    press('Enter')
    type('D')
    expect(last()).toBe(menu(A, wrap('navigation-submenu', B, all(marker('navigation-link', '{"label":"C"}'), marker('navigation-link', '{"label":"D"}')))))
    press('Enter')
    press('Enter')
    type('E')
    expect(readBlocks(last())[0]!.children.map(({ attributes }) => attributes.label)).toEqual(['A', 'B', 'E'])
  })

  it('does not put the words of a nested link into another one than the one around it', async () => {
    const link = (label: string, inside: string) => wrap('navigation-link', `{"label":"${label}"}`, inside)
    const { editor, go, press, last } = await open(menu(link('One', link('Two', marker('navigation-link', '{"label":"Three"}')))))
    go('Three')
    act(() => editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, editor.state.selection.from - 'Three'.length))))
    press('Backspace')
    const [one] = readBlocks(last())[0]!.children
    expect(one!.children.map(({ attributes, children }) => [attributes.label, children.length])).toEqual([['Two', 0], ['Three', 0]])
  })

  it('has a button to add the first link of a submenu, also in a link', async () => {
    const style = document.createElement('style')
    style.textContent = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8')
    document.head.append(style)
    onTestFinished(() => style.remove())
    const { text, last } = await open(menu(wrap('navigation-link', '{"label":"A"}', marker('navigation-submenu', '{"label":"B"}')), marker('navigation-link', '{"label":"C"}')))
    // A link offers it nowhere else.
    expect(within(text).getAllByRole('button', { name: 'Add a block here' })).toHaveLength(1)
    const submenu = text.querySelector<HTMLElement>('[data-block="core/navigation-submenu"]')!
    fireEvent.click(within(submenu).getByRole('button', { name: 'Add a block here' }))
    expect(last()).toBe(menu(wrap('navigation-link', '{"label":"A"}', wrap('navigation-submenu', '{"label":"B"}', marker('navigation-link'))), marker('navigation-link', '{"label":"C"}')))
  })

  it('saves its colors and those of its submenus under their own names, and shows them', async () => {
    const { text, select, last } = await open(menu(A))
    select('navigation')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const paint = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
    paint(/^Text of the links below others: /, '#112233')
    paint(/^Background of the links below others: /, '#ddeeff')
    paint(/^Background of the menu: /, '#ffeedd')
    paint(/^Text of the menu: /, '#445566')
    expect(last()).toBe(wrap(
      'navigation', '{"customTextColor":"#445566","customBackgroundColor":"#ffeedd","customOverlayBackgroundColor":"#ddeeff","customOverlayTextColor":"#112233"}', A,
    ))
    // A block is drawn again a moment after it changed.
    await waitFor(() => {
      const shown = text.querySelector<HTMLElement>('.blocks-menu')!
      expect(shown).toHaveStyle({ color: '#445566', backgroundColor: '#ffeedd' })
      expect(shown.style.getPropertyValue('--blocks-submenu-color')).toBe('#112233')
      expect(shown.style.getPropertyValue('--blocks-submenu-background')).toBe('#ddeeff')
    })
  })

  it('loads nothing for a color', async () => {
    const { text } = await open(wrap('navigation', '{"customOverlayBackgroundColor":"url(https://example.com/x)"}', A))
    expect(text.querySelector<HTMLElement>('.blocks-menu')!.style.getPropertyValue('--blocks-submenu-background')).toBe('')
  })

  it('that the app keeps shows what the app says', async () => {
    const { text } = await open(marker('navigation', '{"ref":12}'))
    expect(await within(text).findByText('Page of core/navigation')).toBeInTheDocument()
  })
})

describe('a feed and a profile', () => {
  it('ask for the address first', async () => {
    const { text, last } = await open(marker('rss'))
    const field = await within(text).findByRole('textbox', { name: 'Address of the feed' })
    act(() => field.focus())
    fireEvent.change(field, { target: { value: 'example.com/feed' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(last()).toBe(marker('rss', '{"feedURL":"https://example.com/feed"}'))
    expect(text).toHaveFocus()
    expect(await within(text).findByText('Page of core/rss')).toBeInTheDocument()
  })

  it('keep the field while somebody types, and give the address up with Escape', async () => {
    const { text, last } = await open(marker('rss'))
    const field = await within(text).findByRole('textbox', { name: 'Address of the feed' })
    // The beginning of an address can be one already.
    fireEvent.change(field, { target: { value: 'example.co' } })
    expect(last()).toBe(marker('rss', '{"feedURL":"https://example.co"}'))
    expect(field).toBeInTheDocument()
    expect(field).toHaveValue('example.co')
    fireEvent.change(field, { target: { value: 'example.com/feed' } })
    expect(last()).toBe(marker('rss', '{"feedURL":"https://example.com/feed"}'))
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(last()).toBe(marker('rss'))
    expect(field).toHaveValue('')
  })

  it('save nothing of an address that is not complete when somebody gives it up', async () => {
    const { text, onChange } = await open(marker('rss'))
    const field = await within(text).findByRole('textbox', { name: 'Address of the feed' })
    fireEvent.change(field, { target: { value: 'not an address' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(field).toHaveValue('')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('leave the key for undo to the browser until an address is saved', async () => {
    const before = all(wrap('paragraph', '', '<p>One!</p>'), marker('rss'))
    const { text, go, type, last } = await open(before.replace('One!', 'One'))
    const field = await within(text).findByRole('textbox', { name: 'Address of the feed' })
    go('One')
    type('!')
    const undo = () => fireEvent.keyDown(field, { key: 'z', ctrlKey: true })
    fireEvent.change(field, { target: { value: 'not an address' } })
    expect(undo()).toBe(true)
    expect(last()).toBe(before)
    fireEvent.change(field, { target: { value: 'example.com/feed' } })
    expect(last()).not.toBe(before)
    expect(undo()).toBe(false)
    expect(last()).toBe(before)
    expect(field).toHaveValue('')
    fireEvent.change(field, { target: { value: 'no address again' } })
    expect(undo()).toBe(true)
    expect(last()).toBe(before)
  })

  it('keep a mail address as it is typed', async () => {
    const { text, select, last } = await open(profiles(marker('social-link', '{"service":"mail"}')))
    select('social-link')
    const field = await within(text).findByRole('textbox', { name: 'Address' })
    fireEvent.change(field, { target: { value: 'me@example.com' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(last()).toBe(profiles(marker('social-link', '{"url":"me@example.com","service":"mail"}')))
  })
})

describe('the services of profiles', () => {
  const NAMES = 'wordpress fivehundredpx amazon bandcamp behance bluesky chain codepen deviantart discord dribbble dropbox etsy facebook feed flickr foursquare '
    + 'goodreads google github gravatar instagram lastfm linkedin mail mastodon meetup medium patreon pinterest pocket reddit snapchat soundcloud spotify '
    + 'telegram threads tiktok tumblr twitch twitter vimeo vk whatsapp x yelp youtube'

  it('are the ones that WordPress offers', () => {
    expect(SERVICES.map(({ slug }) => slug).sort()).toEqual(NAMES.split(' ').sort())
  })

  it('show one that is not offered any more by its name', async () => {
    const { text, select } = await open(profiles(marker('social-link', '{"url":"https://example.com/skype","service":"skype"}'), marker('social-link', '{"url":"https://example.com/nosuchservice","service":"nosuchservice"}')))
    expect(within(text).getByText('Skype')).toBeInTheDocument()
    expect(within(text).getByText('nosuchservice')).toBeInTheDocument()
    select('social-link')
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Leads to' }), { key: 'ArrowDown' })
    expect(await screen.findByRole('option', { name: 'Skype' })).toBeInTheDocument()
  })
})

describe('what the app keeps', () => {
  const PLACES: Readonly<Record<string, HostRecord>> = {
    user: { id: 3, title: 'Ada' },
    term: { id: 5, title: 'News' },
    templatePart: { id: 'top', title: 'Top of the page', theme: 'mine', area: 'header' },
  }
  const findRecords: NonNullable<BlockEditorHost['findRecords']> = async (_, { kind }) => (PLACES[kind] ? [PLACES[kind]] : [])

  it.each([
    ['latest-posts', '', 'Only of one author', 'Ada', '{"selectedAuthor":3}'],
    ['latest-posts', '{"categories":[{"id":2,"value":"Old","more":1}]}', 'Only from these categories', 'News', '{"categories":[{"id":2,"value":"Old","more":1},{"id":5,"name":"News"}]}'],
    // The one that was chosen before loses its place as the last one.
    ['latest-posts', '{"categories":[{"id":3,"name":"Red"}]}', 'Only from these categories', 'News', '{"categories":[{"id":3,"value":"Red"},{"id":5,"name":"News"}]}'],
    ['avatar', '', 'User', 'Ada', '{"userId":3}'],
    ['template-part', '{"slug":"a","theme":"other"}', 'Template part', 'Top of the page', '{"slug":"top","theme":"mine","area":"header"}'],
  ])('is found for %s %s: %s', async (name, before, label, title, after) => {
    const { select, last } = await open(marker(name, before), { findRecords })
    select(name)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('combobox', { name: label }))
    fireEvent.click(await screen.findByRole('option', { name: title }))
    expect(last()).toBe(marker(name, after))
  })

  it.each([
    ['navigation', 'Saved menu', '12', '{"ref":12}'],
    ['latest-posts', 'Only from these categories', '4, 5', '{"categories":[{"id":4,"value":"4"},{"id":5,"name":"5"}]}'],
    ['pattern', 'Pattern', 'theme/hero', '{"slug":"theme/hero"}'],
  ])('can be typed for %s when the app finds none: %s', async (name, label, typed, after) => {
    const { select, last } = await open(marker(name))
    select(name)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const field = await screen.findByRole('textbox', { name: label })
    fireEvent.change(field, { target: { value: typed } })
    fireEvent.blur(field)
    expect(last()).toBe(marker(name, after))
  })
})

describe('turning into another block', () => {
  const turn = (content: string, name: string) => {
    const block = readBlocks(content)[0]!
    const made = siteBlocks().find(({ type }) => type.name === block.name)!.turnsInto?.[`core/${name}`]?.(block)
    return made ? writeBlocks(made) : null
  }

  it.each([
    [marker('archives'), 'calendar', marker('calendar')],
    [marker('categories', '{"taxonomy":"post_tag"}'), 'tag-cloud', marker('tag-cloud')],
    [marker('tag-cloud', '{"className":"is-style-outline mine","align":"left"}'), 'categories', marker('categories', '{"align":"left","className":"mine"}')],
    [marker('site-title', '{"align":"wide","anchor":"x","level":2}'), 'site-logo', marker('site-logo', '{"anchor":"x"}')],
    [A, 'navigation-submenu', marker('navigation-submenu', '{"label":"A","url":"https://example.com/a","kind":"custom"}')],
    [A, 'home-link', marker('home-link', '{"label":"A"}')],
    [A, 'buttons', wrap('buttons', '', `<div class="wp-block-buttons">${wrap('button', '', '<div class="wp-block-button"><a class="wp-block-button__link wp-element-button" href="https://example.com/a">A</a></div>')}</div>`)],
    [marker('navigation-link', '{"label":"A\\u003cimg src=x onerror=alert(1)\\u003e"}'), 'buttons', wrap('buttons', '', `<div class="wp-block-buttons">${wrap('button', '', '<div class="wp-block-button"><a class="wp-block-button__link wp-element-button">A<img src="x"></a></div>')}</div>`)],
    [marker('navigation-link', '{"label":"A","url":"about/"}'), 'buttons', wrap('buttons', '', `<div class="wp-block-buttons">${wrap('button', '', '<div class="wp-block-button"><a class="wp-block-button__link wp-element-button" href="about/">A</a></div>')}</div>`)],
    [marker('calendar'), 'group', wrap('group', '{"layout":{"type":"constrained"}}', `<div class="wp-block-group">${marker('calendar')}</div>`)],
    [marker('navigation-link', '{"label":"A","url":"ftp://example.com/a"}'), 'buttons', null],
  ])('makes of %s: %s', (content, name, made) => {
    expect(turn(content, name)).toBe(made)
  })

  it('does not lose the links in a link', () => {
    const nested = wrap('navigation-link', '{"label":"A"}', marker('navigation-link', '{"label":"B"}'))
    expect(turn(nested, 'search')).toBeNull()
    expect(turn(nested, 'navigation-submenu')).toBe(wrap('navigation-submenu', '{"label":"A"}', marker('navigation-link', '{"label":"B"}')))
  })
})
