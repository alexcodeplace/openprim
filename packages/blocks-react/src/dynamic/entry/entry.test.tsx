// @vitest-environment jsdom
import { readBlocks, writeBlocks, type Block } from '@openprim/blocks'
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { BlockDocument } from '../../document/block-document'
import { nodeName } from '../../document/names'
import { turnChoices } from '../../editing/commands'
import { BlockEditor } from '../../editor/BlockEditor'
import { choiceOf } from '../../editor/titles'
import { textBlocks } from '../../text'
import type { BlockEditorHost } from '../../types'
import { entryBlocks } from './index'

const marker = (name: string, attributes = '') => `<!-- wp:${name} ${attributes && `${attributes} `}/-->`
const wrap = (name: string, attributes: string, html: string) => `<!-- wp:${name}${attributes && ` ${attributes}`} -->\n${html}\n<!-- /wp:${name} -->`
const all = (...blocks: string[]) => blocks.join('\n\n')
const loop = (attributes: string, ...blocks: string[]) => wrap('query', attributes, `<div class="wp-block-query">${all(...blocks)}</div>`)
const comments = (...blocks: string[]) => wrap('comments', '', `<div class="wp-block-comments">${all(...blocks)}</div>`)
const p = (html: string) => wrap('paragraph', '', `<p>${html}</p>`)
const pages = (kind: string, attributes = '') => wrap(`${kind}-pagination`, attributes, all(marker(`${kind}-pagination-previous`), marker(`${kind}-pagination-numbers`), marker(`${kind}-pagination-next`)))
const POST_DATE = '{"metadata":{"bindings":{"datetime":{"source":"core/post-data","args":{"field":"date"}}}}}'
const BLOCKS = [...textBlocks(), ...entryBlocks()]

type PreviewBlock = NonNullable<BlockEditorHost['previewBlock']>

async function open(content: string, host?: BlockEditorHost, blocks = BLOCKS) {
  const onChange = vi.fn<(content: string) => void>()
  const previewBlock = vi.fn<PreviewBlock>(async ({ name }) => `<p>Page of ${name ?? ''}</p>`)
  const answers = host ?? { previewBlock }
  function Field() {
    const [value, setValue] = useState(content)
    return (
      <BlockEditor
        aria-label="Text"
        blocks={blocks}
        host={answers}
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
  /** Puts the cursor into the empty text of the first block with this name. */
  const enter = (name: string) => act(() => {
    const at = find((node) => node.type.name === nodeName(`core/${name}`))
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at + 2)))
  })
  const press = (key: string, more: object = {}) => fireEvent.keyDown(text, { key, ...more })
  const type = (words: string) => {
    for (const letter of words) act(() => {
      const { view, state } = editor
      const { from, to } = state.selection
      if (!view.someProp('handleTextInput', (use) => use(view, from, to, letter, () => state.tr.insertText(letter, from, to)))) view.dispatch(state.tr.insertText(letter, from, to))
    })
  }
  const settings = (name: string) => {
    select(name)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  }
  const set = (label: string, value: string) => {
    const field = screen.getByRole('textbox', { name: label })
    fireEvent.change(field, { target: { value } })
    fireEvent.blur(field)
  }
  return { onChange, previewBlock, text, editor, go, select, enter, press, type, settings, set, container, last: () => onChange.mock.lastCall?.[0] ?? '' }
}

/** Chooses one of a list. */
async function choose(label: string, name: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' })
  fireEvent.keyDown(await screen.findByRole('option', { name }), { key: 'Enter' })
}

/** Which blocks stand in which. */
const names = (blocks: readonly Block[]): unknown[] => blocks.filter(({ name }) => name !== null).map(({ name, children }) => (children.length > 0 ? [name, names(children)] : name))
const attributesOf = (content: string) => readBlocks(content)[0]!.attributes
/** The numbers of the loops, from the top. */
const numbers = (content: string) => readBlocks(content).filter(({ name }) => name === 'core/query').map(({ attributes }) => attributes.queryId)
/** What a loop says when WordPress makes it, up to `inherit`. */
const QUERY = '"perPage":3,"pages":0,"offset":0,"postType":"post","order":"desc","orderBy":"date","author":"","search":"","exclude":[],"sticky":""'

describe('the blocks for posts, loops and comments', () => {
  it('open everything that is saved, without a change', async () => {
    const alone = entryBlocks().filter(({ type }) => !type.children && !type.parents).map(({ type }) => marker(type.name.replace('core/', '')))
    const content = all(
      ...alone,
      loop('{"queryId":3}', wrap('post-template', '{"layout":{"type":"grid","columnCount":3}}', marker('post-title')), pages('query'), wrap('query-no-results', '', p('None'))),
      wrap('terms-query', '', `<div class="wp-block-terms-query">${wrap('term-template', '', marker('term-name'))}</div>`),
      comments(marker('comments-title'), wrap('comment-template', '', marker('comment-content')), pages('comments')),
    )
    const { text, onChange } = await open(content)
    expect(text.querySelector('[data-closed]')).toBeNull()
    const shown = new Set([...text.querySelectorAll<HTMLElement>('[data-block]')].map(({ dataset }) => dataset.block))
    expect(entryBlocks().map(({ type }) => type.name).filter((name) => !shown.has(name))).toEqual([])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('leave blocks for comments closed that WordPress does not know either', async () => {
    const { text, onChange } = await open(all(marker('comment-author-avatar', '{"width":48,"height":48}'), wrap('post-comment', '{"commentId":1}', marker('comment-content'))))
    expect(text.querySelectorAll('[data-closed]')).toHaveLength(2)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('ask the app with the loop around them, and again when it changes', async () => {
    const { text, previewBlock, settings } = await open(loop('{"queryId":3}', wrap('post-template', '', marker('post-title', '{"level":3,"textColor":"red"}'))))
    expect(await within(text).findByText('Page of core/post-title')).toBeInTheDocument()
    const [block, { around }] = previewBlock.mock.calls[0]!
    expect(block.attributes).toEqual({ level: 3 })
    expect(around.map(({ name }) => name)).toEqual(['core/query', 'core/post-template'])
    settings('query')
    fireEvent.click(screen.getByRole('switch', { name: 'Change pages without loading the whole page again' }))
    await waitFor(() => expect(previewBlock.mock.lastCall?.[1].around[0]?.attributes).toEqual({ queryId: 3, enhancedPagination: true }))
  })

  it('are offered only when the app fills them', async () => {
    await open('', {})
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    expect(await screen.findByRole('option', { name: /^Paragraph/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /^Excerpt/ })).toBeNull()
  })

  it('do not ask again for all of them with every key', async () => {
    const { text, previewBlock, go, type } = await open(loop('', wrap('post-template', '', all(marker('post-title'), marker('post-excerpt'), p('One')))))
    await within(text).findByText('Page of core/post-title')
    await within(text).findByText('Page of core/post-excerpt')
    expect(previewBlock).toHaveBeenCalledTimes(2)
    go('One')
    type(' more')
    expect(within(text).getByText('One more')).toBeInTheDocument()
    expect(previewBlock).toHaveBeenCalledTimes(2)
  })

  it('offer the content of the post in a loop, and everywhere in a template', async () => {
    const offers = (options?: { isTemplate: boolean }) => {
      const { type } = entryBlocks({}, options).find((block) => block.type.name === 'core/post-content')!
      return type.ancestors
    }
    expect(offers()).toEqual(['core/query'])
    expect(offers({ isTemplate: true })).toBeUndefined()
    await open('', undefined, [...textBlocks(), ...entryBlocks({}, { isTemplate: true })])
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    expect(await screen.findByRole('option', { name: /^Post content/ })).toBeInTheDocument()
  })

  it('are offered where they make sense', async () => {
    const outside = await open(p('One'))
    outside.go('One')
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    const titles = (await screen.findAllByRole('option')).map((option) => option.textContent ?? '')
    for (const title of ['Post title', 'Excerpt', 'List of posts', 'Reading time', 'Comments']) expect(titles.some((shown) => shown.startsWith(title))).toBe(true)
    for (const title of ['Comment date', 'Design of each post', 'Previous page', 'Post content', 'AuthorPicture', 'Comments, old version']) {
      expect(titles.filter((shown) => shown.startsWith(title))).toEqual([])
    }
  })

  it('are offered in what the page repeats, however deep', async () => {
    const { go } = await open(comments(wrap('comment-template', '', wrap('details', '', `<details class="wp-block-details"><summary>More</summary>${p('Here')}</details>`))))
    go('Here')
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    expect(await screen.findByRole('option', { name: /^Comment date/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /^Design of each post/ })).toBeNull()
  })

  it('can come back into comments that lost them', async () => {
    const { go } = await open(comments(p('Here')))
    go('Here')
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    expect(await screen.findByRole('option', { name: /^Pages of the comments/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /^Design of each comment/ })).toBeInTheDocument()
  })

  it('have no problem that a tool can find', async () => {
    const { container, text } = await open(all(marker('post-title'), loop('', wrap('post-template', '', marker('post-excerpt')), pages('query', '{"paginationArrow":"arrow"}')), marker('post-navigation-link', '{"showTitle":true,"arrow":"chevron"}')))
    await within(text).findByText('Page of core/post-title')
    expect(await axe(container)).toHaveNoViolations()
  })
})

describe('a loop', () => {
  it.each(['query', 'comments'])('is selected as a whole when it is new, as in %s', async (name) => {
    const { editor, type, press } = await open('')
    type(`/${name}`)
    await screen.findAllByRole('option')
    press('Enter')
    const { selection } = editor.state
    expect(selection instanceof NodeSelection && selection.node.type.name).toBe(nodeName(`core/${name}`))
  })

  it('starts with a design, pages and what to say when it is empty', async () => {
    const { type, press, last } = await open('')
    type('/query')
    await screen.findAllByRole('option')
    press('Enter')
    const [made] = readBlocks(last())
    expect(names([made!])).toEqual([['core/query', [
      ['core/post-template', ['core/post-title', 'core/post-date']],
      ['core/query-pagination', ['core/query-pagination-previous', 'core/query-pagination-numbers', 'core/query-pagination-next']],
      ['core/query-no-results', ['core/paragraph']],
    ]]])
    expect(made!.attributes).toEqual({
      queryId: 0,
      query: {
        perPage: 10, pages: 0, offset: 0, postType: 'post', order: 'desc', orderBy: 'date', author: '', search: '', exclude: [], sticky: '', inherit: true,
        taxQuery: null, parents: [], format: [], excludeCurrent: null,
      },
    })
  })

  it('gets a number of its own when it is a copy, and loses it with undo', async () => {
    const saved = loop('{"queryId":4}', wrap('post-template', '', marker('post-title')))
    const { select, press, last } = await open(saved)
    select('query')
    press('D', { ctrlKey: true, shiftKey: true, keyCode: 68 })
    expect(numbers(last())).toEqual([4, 5])
    press('z', { ctrlKey: true })
    expect(last()).toBe(saved)
  })

  it('keeps its number when a copy comes to stand above it', async () => {
    const saved = loop('{"queryId":4}', wrap('post-template', '', marker('post-title')))
    const { editor, press, last } = await open(saved)
    const [node] = editor.state.doc.children
    act(() => editor.view.dispatch(editor.state.tr.insert(0, node!)))
    expect(numbers(last())).toEqual([5, 4])
    press('z', { ctrlKey: true })
    expect(last()).toBe(saved)
  })

  it('keeps its number when it moves, and when it is cut and comes back once', async () => {
    const saved = all(loop('{"queryId":4}'), p('One'), loop('{"queryId":7}'))
    const { editor, last } = await open(saved)
    const [node] = editor.state.doc.children
    act(() => {
      const tr = editor.state.tr.delete(0, node!.nodeSize)
      editor.view.dispatch(tr.insert(tr.doc.content.size, node!))
    })
    expect(numbers(last())).toEqual([7, 4])
    act(() => editor.view.dispatch(editor.state.tr.delete(editor.state.doc.content.size - node!.nodeSize, editor.state.doc.content.size)))
    act(() => editor.view.dispatch(editor.state.tr.insert(0, node!)))
    expect(numbers(last())).toEqual([4, 7])
    act(() => editor.view.dispatch(editor.state.tr.insert(0, node!)))
    expect(numbers(last())).toEqual([8, 4, 7])
  })

  it('leaves the numbers of a saved text alone', async () => {
    const twice = all(loop('{"queryId":1}'), loop('{"queryId":1}'), loop(''))
    const { go, type, last } = await open(all(twice, p('One')))
    go('One')
    type('!')
    expect(last()).toBe(all(twice, p('One!')))
  })

  it('changes only what somebody chose, and adds nothing else', async () => {
    const { settings, set, last } = await open(loop('{"queryId":1,"query":{"perPage":3,"inherit":false,"postType":"post","mine":1}}'))
    settings('query')
    set('Posts on a page', '500')
    expect(attributesOf(last()).query).toEqual({ perPage: 100, inherit: false, postType: 'post', mine: 1 })
    set('Posts on a page', '')
    expect(attributesOf(last()).query).toMatchObject({ perPage: null })
    fireEvent.click(screen.getByRole('switch', { name: 'Leave out the post it stands in' }))
    expect(attributesOf(last()).query).toMatchObject({ excludeCurrent: true })
  })

  it('writes its settings as WordPress does', async () => {
    const { settings, set, last } = await open(loop(`{"queryId":1,"query":{${QUERY},"inherit":false}}`))
    settings('query')
    set('Leave out the first', '3')
    expect(last()).toBe(loop(`{"queryId":1,"query":{${QUERY.replace('"offset":0', '"offset":"3"')},"inherit":false}}`))
    set('Leave out the first', '')
    set('Most pages', '3')
    expect(last()).toBe(loop(`{"queryId":1,"query":{${QUERY.replace('"pages":0', '"pages":"3"')},"inherit":false}}`))
    set('Most pages', '')
    await choose('Kind of content', 'Pages')
    await waitFor(() => expect(last()).toBe(loop(`{"queryId":1,"query":{${QUERY.replace('"postType":"post"', '"postType":"page"')},"inherit":false,"parents":[],"format":[]}}`)))
    await choose('Which posts', 'Those of the page it stands on')
    await waitFor(() => expect(attributesOf(last()).query).toMatchObject({ inherit: true, perPage: 10 }))
  })

  it('shows only the posts of some authors, terms and formats', async () => {
    const { settings, set, last } = await open(loop(`{"queryId":1,"query":{${QUERY},"inherit":false}}`))
    const said = () => attributesOf(last()).query
    settings('query')
    set('Only by these authors', '3, 5')
    expect(said()).toMatchObject({ author: '3,5' })
    set('Categories: only these', '2')
    expect(said()).toMatchObject({ taxQuery: { include: { category: [2] } } })
    set('Tags: not these', '4 6')
    expect(said()).toMatchObject({ taxQuery: { include: { category: [2] }, exclude: { post_tag: [4, 6] } } })
    set('Categories: only these', '')
    expect(attributesOf(last()).query).toHaveProperty('taxQuery', { exclude: { post_tag: [4, 6] } })
    set('Tags: not these', '')
    expect(said()).not.toHaveProperty('taxQuery')
    expect(last()).toBe(loop(`{"queryId":1,"query":{${QUERY.replace('"author":""', '"author":"3,5"')},"inherit":false}}`))
    fireEvent.click(screen.getByRole('combobox', { name: 'Only these formats' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Gallery' }))
    await waitFor(() => expect(said()).toMatchObject({ format: ['gallery'] }))
  })

  it('does not take a term into both lists', async () => {
    const { settings, set, last, onChange } = await open(loop(`{"queryId":1,"query":{${QUERY},"inherit":false,"taxQuery":{"include":{"category":[3]}}}}`))
    settings('query')
    set('Categories: not these', '3')
    expect(onChange).not.toHaveBeenCalled()
    set('Categories: not these', '3, 4')
    expect(last()).toBe(loop(`{"queryId":1,"query":{${QUERY},"inherit":false,"taxQuery":{"include":{"category":[3]},"exclude":{"category":[4]}}}}`))
  })

  it('keeps its terms, authors and words when it shows pages, and loses only the pinned posts and the pages around', async () => {
    const saved = (type: string, sticky: string, more: string) => loop(
      `{"queryId":1,"query":{"perPage":3,"pages":"4","offset":"2","postType":"${type}","order":"desc","orderBy":"date","author":"2","search":"word","exclude":[],"sticky":"${sticky}","inherit":false,"taxQuery":{"include":{"category":[3],"post_tag":[5]}}${more}}}`,
      wrap('post-template', '', marker('post-title')),
    )
    const { settings, set, last } = await open(saved('post', 'only', ''))
    settings('query')
    await choose('Kind of content', 'Pages')
    await waitFor(() => expect(last()).toBe(saved('page', '', ',"parents":[],"format":[]')))
    expect(screen.queryByRole('textbox', { name: 'Categories: only these' })).toBeNull()
    set('Only pages inside of these', '462')
    expect(last()).toBe(saved('page', '', ',"parents":[462],"format":[]'))
    await choose('Kind of content', 'Posts')
    await waitFor(() => expect(last()).toBe(saved('post', '', ',"parents":[],"format":[]')))
    expect(screen.getByRole('textbox', { name: 'Categories: only these' })).toHaveValue('3')
  })

  it('of an older version shows its terms, and is only written in the way of today when it changes itself', async () => {
    const older = (words: string) => loop(`{"queryId":1,"query":{${QUERY},"inherit":false,"categoryIds":[3],"tagIds":[5]}}`, wrap('post-template', '', p(words)))
    const { go, type, settings, set, last } = await open(older('One'))
    go('One')
    type('!')
    expect(last()).toBe(older('One!'))
    settings('query')
    expect(screen.getByRole('textbox', { name: 'Categories: only these' })).toHaveValue('3')
    expect(screen.getByRole('textbox', { name: 'Tags: only these' })).toHaveValue('5')
    set('Posts on a page', '4')
    expect(last()).toBe(loop(
      `{"queryId":1,"query":{${QUERY.replace('"perPage":3', '"perPage":4')},"inherit":false,"taxQuery":{"include":{"category":[3],"post_tag":[5]}}}}`,
      wrap('post-template', '', p('One!')),
    ))
  })

  it('loses no terms that stand there in two older ways', async () => {
    const saved = (terms: string) => loop(`{"queryId":1,"query":{${QUERY},"inherit":false,"categoryIds":[],"tagIds":[],"taxQuery":${terms}}}`)
    const { settings, set, last } = await open(saved('{"category":[3]}'))
    settings('query')
    expect(screen.getByRole('textbox', { name: 'Categories: only these' })).toHaveValue('3')
    set('Tags: only these', '5')
    expect(last()).toBe(saved('{"include":{"category":[3],"post_tag":[5]}}'))
  })

  it('says how many posts there are, or which ones are shown', async () => {
    const saved = loop('', marker('query-total'))
    const { settings, last } = await open(saved)
    settings('query-total')
    await choose('What it shows', 'Which of them are on the page')
    await waitFor(() => expect(last()).toBe(loop('', marker('query-total', '{"displayType":"range-display"}'))))
    await choose('What it shows', 'How many posts there are')
    await waitFor(() => expect(last()).toBe(saved))
  })

  it.each([
    ['page', '"postType":"page","parents":[9]', 'Projects'],
    ['user', '"postType":"post","author":"9"', 'Ada'],
  ] as const)('asks the app for the name of a %s that it shows', async (kind, said, title) => {
    const findRecords = vi.fn<NonNullable<BlockEditorHost['findRecords']>>(async (_, question) => (question.kind === kind && question.ids?.includes(9) ? [{ id: 9, title }] : []))
    const { settings } = await open(loop(`{"queryId":1,"query":{"inherit":false,${said}}}`), { previewBlock: async () => '', findRecords })
    settings('query')
    expect(await screen.findByRole('button', { name: `Remove ${title}` })).toBeInTheDocument()
    expect(findRecords).toHaveBeenCalledWith('', expect.objectContaining({ kind, ids: [9] }))
  })

  it('shows its posts side by side or below each other', async () => {
    const { select, last } = await open(loop('', wrap('post-template', '', marker('post-title'))))
    select('post-template')
    fireEvent.click(screen.getByRole('button', { name: 'As a grid' }))
    expect(readBlocks(last())[0]!.children[0]!.attributes).toEqual({ layout: { type: 'grid', columnCount: 3 } })
    fireEvent.click(screen.getByRole('button', { name: 'As a list' }))
    expect(readBlocks(last())[0]!.children[0]!.attributes).toEqual({ layout: { type: 'default' } })
  })

  it('has the words of its links in their places', async () => {
    const { text, enter, type, last, settings } = await open(loop('', pages('query', '{"paginationArrow":"arrow"}')))
    enter('query-pagination-next')
    type('A & B')
    const next = () => readBlocks(last())[0]!.children[0]!.children[2]!.attributes
    expect(next()).toEqual({ label: 'A & B' })
    const link = () => within(text).getByText('A & B').closest('[data-block]')!
    expect(link().querySelector('svg')).not.toBeNull()
    settings('query-pagination')
    fireEvent.click(screen.getByRole('switch', { name: 'Show words beside the arrow' }))
    expect(readBlocks(last())[0]!.children[0]!.attributes).toEqual({ paginationArrow: 'arrow', showLabel: false })
    expect(within(text).getByText('A & B')).not.toBeVisible()
  })
})

describe('new comments', () => {
  it('have all their parts, as WordPress writes them', () => {
    const { type, choices: [{ children }] } = entryBlocks().find((block) => block.type.name === 'core/comments')!
    const written = type.write({ values: type.defaults, fields: {}, children: children! })
    const small = '{"fontSize":"small"}'
    expect(writeBlocks([{ name: type.name, attributes: {}, parts: ['\n', ...written.parts, '\n'], children: children! }])).toBe(comments(
      marker('comments-title'),
      wrap('comment-template', '', wrap('columns', '', `<div class="wp-block-columns">${all(
        wrap('column', '{"width":"40px"}', `<div class="wp-block-column" style="flex-basis:40px">${marker('avatar', '{"size":40,"style":{"border":{"radius":"20px"}}}')}</div>`),
        wrap('column', '', `<div class="wp-block-column">${all(
          marker('comment-author-name', small),
          wrap('group', '{"style":{"spacing":{"margin":{"top":"0px","bottom":"0px"}}},"layout":{"type":"flex"}}', `<div class="wp-block-group" style="margin-top:0px;margin-bottom:0px">${all(marker('comment-date', small), marker('comment-edit-link', small))}</div>`),
          marker('comment-content'),
          marker('comment-reply-link', small),
        )}</div>`),
      )}</div>`)),
      pages('comments'),
      marker('post-comments-form'),
    ))
  })
})

describe('settings', () => {
  it('keep the spaces between names, and an empty sign', async () => {
    const { settings, set, last } = await open(marker('post-terms', '{"term":"category"}'))
    settings('post-terms')
    set('Between the names', ' / ')
    expect(last()).toBe(marker('post-terms', '{"term":"category","separator":" / "}'))
    set('Between the names', '')
    expect(last()).toBe(marker('post-terms', '{"term":"category","separator":""}'))
    set('Between the names', ', ')
    expect(last()).toBe(marker('post-terms', '{"term":"category"}'))
  })

  it('turn off what is on without a word', async () => {
    const { settings, last } = await open(marker('post-excerpt'))
    settings('post-excerpt')
    const line = () => screen.getByRole('switch', { name: 'Link on a line of its own' })
    fireEvent.click(line())
    expect(last()).toBe(marker('post-excerpt', '{"showMoreOnNewLine":false}'))
    fireEvent.click(line())
    expect(last()).toBe(marker('post-excerpt'))
  })

  it('write words as HTML, and show them as words', async () => {
    const { settings, set, last } = await open(marker('post-excerpt'))
    settings('post-excerpt')
    set('Words of the link', 'More & 1 < 2')
    expect(attributesOf(last())).toEqual({ moreText: 'More &amp; 1 &lt; 2' })
    expect(screen.getByRole('textbox', { name: 'Words of the link' })).toHaveValue('More & 1 < 2')
    set('Most words', '3')
    expect(attributesOf(last())).toMatchObject({ excerptLength: 10 })
  })

  it('let somebody type a number that starts with one that is too small', async () => {
    const { settings, last } = await open(marker('post-excerpt'))
    settings('post-excerpt')
    const field = screen.getByRole('textbox', { name: 'Most words' })
    fireEvent.change(field, { target: { value: '5' } })
    expect(field).toHaveValue('5')
    fireEvent.change(field, { target: { value: '50' } })
    expect(last()).toBe(marker('post-excerpt', '{"excerptLength":50}'))
  })

  it('of a picture write only what somebody chose', async () => {
    const { settings, set, last } = await open(marker('post-featured-image'))
    settings('post-featured-image')
    set('Height', '3px')
    expect(last()).toBe(marker('post-featured-image', '{"width":"auto","height":"3px"}'))
    fireEvent.change(screen.getByLabelText(/^Color over the picture: /), { target: { value: '#112233' } })
    expect(last()).toBe(marker('post-featured-image', '{"width":"auto","height":"3px","customOverlayColor":"#112233"}'))
  })

  it('of a picture leave the strength of its color to whoever chose the color', async () => {
    const colored = marker('post-featured-image', '{"overlayColor":"contrast"}')
    const { settings, set, last } = await open(colored)
    settings('post-featured-image')
    set('Strength of the color', '50')
    expect(last()).toBe(marker('post-featured-image', '{"overlayColor":"contrast","dimRatio":50}'))
    set('Strength of the color', '0')
    expect(last()).toBe(colored)
  })

  it('change where a date comes from', async () => {
    const { settings, last } = await open(marker('post-date', POST_DATE))
    settings('post-date')
    await choose('Which date', 'Last change')
    await waitFor(() => expect(attributesOf(last())).toEqual({
      metadata: { bindings: { datetime: { source: 'core/post-data', args: { field: 'modified' } } } }, className: 'wp-block-post-date__modified-date',
    }))
    await choose('Which date', 'A fixed date')
    await waitFor(() => expect(attributesOf(last())).toEqual({ datetime: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) }))
    expect(screen.getByLabelText('Date and time')).toHaveAttribute('type', 'datetime-local')
  })
})

describe('a date', () => {
  it('is called what it is, whatever else it says', () => {
    const block = entryBlocks().find(({ type }) => type.name === 'core/post-date')!
    const title = (attributes: string) => choiceOf(block, attributesOf(marker('post-date', attributes))).title
    expect(title(POST_DATE.replace('{"metadata":{', '{"metadata":{"name":"Mine",'))).toBe('Post date')
    expect(title(POST_DATE.replace('"date"', '"modified"'))).toBe('Last change')
    expect(title('{"datetime":"2026-12-24T15:12:23.762Z"}')).toBe('Date')
  })
})

describe('turning into another block', () => {
  const turn = (content: string, name: string) => {
    const block = readBlocks(content)[0]!
    const made = entryBlocks().find(({ type }) => type.name === block.name)!.turnsInto?.[`core/${name}`]?.(block)
    return made ? writeBlocks(made) : null
  }

  it.each([
    [marker('post-excerpt', '{"moreText":"x","textColor":"red"}'), 'post-content', marker('post-content', '{"textColor":"red"}')],
    [marker('post-content'), 'post-excerpt', marker('post-excerpt')],
    [marker('post-comments-count', '{"fontSize":"small"}'), 'post-comments-link', marker('post-comments-link', '{"fontSize":"small"}')],
    [marker('post-title'), 'group', wrap('group', '{"layout":{"type":"constrained"}}', `<div class="wp-block-group">${marker('post-title')}</div>`)],
  ])('makes of %s: %s', (content, name, made) => {
    expect(turn(content, name)).toBe(made)
  })

  it.each([
    ['only in a loop', loop('', wrap('post-template', '', marker('post-excerpt'))), ['core/post-content', 'core/details']],
    ['not in the post itself', marker('post-excerpt'), ['core/details']],
  ])('offers the content of the post %s', async (_, content, offered) => {
    const { select, editor } = await open(content)
    select('post-excerpt')
    expect(turnChoices(editor.state.tr, new BlockDocument(BLOCKS))).toEqual(offered)
  })

  it('gives the old comments all their parts', () => {
    expect(readBlocks(turn(marker('post-comments'), 'comments')!)[0]!.children.filter(({ name }) => name).map(({ name }) => name)).toEqual([
      'core/comments-title', 'core/comment-template', 'core/comments-pagination', 'core/post-comments-form',
    ])
  })
})
