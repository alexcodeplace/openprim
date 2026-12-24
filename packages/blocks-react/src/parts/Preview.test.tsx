// @vitest-environment jsdom
import { writeBlocks, type BlockType } from '@openprim/blocks'
import type { Editor } from '@tiptap/core'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BlockEditor } from '../editor/BlockEditor'
import { nodeName } from '../document/names'
import { saved, testBlocks } from '../test-blocks'
import type { BlockEditorHost, EditorBlock } from '../types'
import { Preview } from './Preview'

const news: BlockType = {
  name: 'core/news',
  group: 'dynamic',
  defaults: { count: 5 },
  fields: [],
  supports: ['color', 'className', 'spacing'],
  dynamic: true,
  read: (block) => ({ values: block.attributes, fields: {}, children: [] }),
  write: ({ values }) => ({ attributes: values, parts: [] }),
}
const Dot = () => <svg viewBox="0 0 8 8" aria-hidden="true" />
const newsBlock: EditorBlock = {
  type: news,
  choices: [{ key: 'news', title: 'News', hint: 'For a test', icon: Dot }],
  View: (view) => <Preview title="News" view={view} />,
}

const { paragraph: p } = saved
const group = (attributes: string, ...children: string[]) => `<!-- wp:group ${attributes} -->\n<div>${children.join('\n\n')}</div>\n<!-- /wp:group -->`

async function open(content: string, host: BlockEditorHost) {
  render(<BlockEditor aria-label="Text" blocks={[...testBlocks(), newsBlock]} host={host} value={content} onValueChange={() => undefined} />)
  const text = await screen.findByRole('textbox', { name: 'Text' })
  const { editor } = text as HTMLElement & { editor: Editor }
  const find = (name: string) => {
    let found = -1
    editor.state.doc.descendants((node, position) => { if (found < 0 && node.type.name === nodeName(name)) found = position })
    return found
  }
  const setValues = (name: string, values: object) => act(() => editor.view.dispatch(editor.state.tr.setNodeAttribute(find(name), 'values', values)))
  return { text, editor, find, setValues }
}

describe('a preview', () => {
  it('asks with the blocks around, and without what the editor draws itself', async () => {
    const previewBlock = vi.fn<NonNullable<BlockEditorHost['previewBlock']>>(async () => '<p>Fresh <a href="/x">news</a></p>')
    const { text } = await open(group('{"tagName":"section"}', '<!-- wp:news {"count":3,"textColor":"red","className":"a","style":{"spacing":{"padding":"1px"}}} /-->'), { previewBlock })
    expect(await within(text).findByText('news')).toBeInTheDocument()
    expect(previewBlock).toHaveBeenCalledTimes(1)
    const [block, { around }] = previewBlock.mock.calls[0]!
    expect(block).toEqual({ name: 'core/news', attributes: { count: 3 }, parts: [], children: [] })
    expect(around).toEqual([{ name: 'core/group', attributes: { tagName: 'section' }, parts: [], children: [] }])
    // A link in it would leave the editor.
    expect(within(text).getByText('news').closest('[inert]')).not.toBeNull()
  })

  it('asks about a block with thousands of others in each other', async () => {
    const box: EditorBlock = {
      ...newsBlock,
      type: {
        ...news,
        name: 'core/box',
        children: 'any',
        read: ({ attributes, children }) => ({ values: attributes, fields: {}, children }),
        write: ({ values }) => ({ attributes: values, parts: ['\n', null, '\n'] }),
      },
      View: (view) => <><Preview title="Box" view={view} />{view.content}</>,
    }
    const [before, after] = saved.group('|').split('|') as [string, string]
    const inside = before.repeat(20_000) + p('One') + after.repeat(20_000)
    let asked = ''
    render(<BlockEditor aria-label="Text" blocks={[...testBlocks(), box]} host={{ previewBlock: async ({ children }) => { asked = writeBlocks(children); return '<p>Drawn</p>' } }} value={`<!-- wp:box -->\n${inside}\n<!-- /wp:box -->`} onValueChange={() => undefined} />)
    expect(await screen.findByText('Drawn')).toBeInTheDocument()
    expect(asked === inside).toBe(true)
  })

  it('asks again when the block or one around it changes, and not for anything else', async () => {
    const previewBlock = vi.fn<NonNullable<BlockEditorHost['previewBlock']>>(async ({ attributes }, { around }) => `<p>${JSON.stringify([attributes, around[0]?.attributes])}</p>`)
    const { text, editor, find, setValues } = await open(group('{"tagName":"section"}', p('One'), '<!-- wp:news /-->'), { previewBlock })
    await within(text).findByText('[{},{"tagName":"section"}]')
    act(() => editor.view.dispatch(editor.state.tr.insertText('x', find('core/paragraph') + 2)))
    setValues('core/news', { textColor: 'red' })
    expect(previewBlock).toHaveBeenCalledTimes(1)
    setValues('core/news', { count: 2 })
    expect(await within(text).findByText('[{"count":2},{"tagName":"section"}]')).toBeInTheDocument()
    setValues('core/group', { tagName: 'aside' })
    expect(await within(text).findByText('[{"count":2},{"tagName":"aside"}]')).toBeInTheDocument()
    expect(previewBlock).toHaveBeenCalledTimes(3)
  })

  it('shows the last answer, and stops the question before', async () => {
    const answers: ((html: string) => void)[] = []
    const signals: AbortSignal[] = []
    const previewBlock: BlockEditorHost['previewBlock'] = (_, { signal }) => new Promise((resolve) => {
      signals.push(signal)
      answers.push(resolve)
    })
    const { text, setValues } = await open('<!-- wp:news /-->', { previewBlock })
    await waitFor(() => expect(answers).toHaveLength(1))
    setValues('core/news', { count: 2 })
    await waitFor(() => expect(answers).toHaveLength(2))
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, false])
    await act(async () => {
      answers[1]!('<p>New</p>')
      answers[0]!('<p>Old</p>')
    })
    expect(within(text).getByText('New')).toBeInTheDocument()
    expect(within(text).queryByText('Old')).toBeNull()
  })

  it('stops the question when its block goes', async () => {
    const signals: AbortSignal[] = []
    const previewBlock: BlockEditorHost['previewBlock'] = (_, { signal }) => {
      signals.push(signal)
      return new Promise(() => undefined)
    }
    const { editor, find } = await open(`${p('One')}\n\n<!-- wp:news /-->`, { previewBlock })
    await waitFor(() => expect(signals).toHaveLength(1))
    expect(signals[0]!.aborted).toBe(false)
    act(() => editor.view.dispatch(editor.state.tr.delete(find('core/news'), find('core/news') + 1)))
    await waitFor(() => expect(signals[0]!.aborted).toBe(true))
    expect(signals).toHaveLength(1)
  })

  it('says that nothing is there, and asks again after a failure', async () => {
    const previewBlock = vi.fn<NonNullable<BlockEditorHost['previewBlock']>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('')
    const { text } = await open('<!-- wp:news /-->', { previewBlock })
    fireEvent.click(await within(text).findByRole('button', { name: 'Try again' }))
    expect(await within(text).findByText('The page shows nothing here right now.')).toBeInTheDocument()
    expect(previewBlock).toHaveBeenCalledTimes(2)
  })

  it('has only its title in an app that gives no previews', async () => {
    const { text } = await open('<!-- wp:news /-->', {})
    expect(within(text).getByText('News')).toBeInTheDocument()
    expect(within(text).queryByText('The page shows nothing here right now.')).toBeNull()
  })
})
