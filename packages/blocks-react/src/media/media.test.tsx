// @vitest-environment jsdom
import { closeBlock, readBlocks, writeBlocks, type Attributes, type Block, type BlockType } from '@openprim/blocks'
import { audio, cover, file, gallery, icon, image, mediaText, playlist, playlistTrack, video } from '@openprim/blocks/media'
import type { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { setValues } from '../editor/actions'
import { BlockEditor } from '../editor/BlockEditor'
import { textBlocks } from '../text'
import type { BlockEditorHost, BlockEditorProps, HostFile } from '../types'
import { mediaBlocks } from './index'

const make = (type: BlockType, values: Attributes = {}, fields: Record<string, string> = {}, children: Block[] = []): Block => closeBlock(type, { values, fields, children })
const p = (text = ''): Block => ({ name: 'core/paragraph', attributes: {}, parts: [`\n<p>${text}</p>\n`], children: [] })
const all = (...blocks: Block[]) => blocks.map((block) => writeBlocks([block])).join('\n\n')

const PICTURE: HostFile = { url: '/files/lake.jpg', id: 7, name: 'lake', alt: 'A lake', caption: 'Early <3' }
/** A picture that stands in its address. */
const DATA = 'data:image/png;base64,iVBORw0KGgo='
const photo = () => new File(['x'], 'lake.jpg', { type: 'image/jpeg' })

async function open(content: string, props: Partial<BlockEditorProps> = {}) {
  const onChange = vi.fn<(content: string) => void>()
  const blocks = [...textBlocks(), ...mediaBlocks()]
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
  const { container, unmount } = render(<Field />)
  const text = await screen.findByRole('textbox', { name: 'Text' })
  const { editor } = text as HTMLElement & { editor: Editor }
  act(() => editor.view.focus())
  fireEvent.focusIn(text)
  const select = (position = 0) => act(() => editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position))))
  /** Puts the cursor to the start of the text at this place in the order of all texts. */
  const goTo = (index: number) => act(() => {
    const starts: number[] = []
    editor.state.doc.descendants((node, position) => { if (node.inlineContent) starts.push(position + 1) })
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, starts.at(index)!)))
  })
  const type = (words: string) => {
    for (const letter of words) act(() => {
      const { view, state } = editor
      const { from, to } = state.selection
      if (!view.someProp('handleTextInput', (use) => use(view, from, to, letter, () => state.tr.insertText(letter, from, to)))) view.dispatch(state.tr.insertText(letter, from, to))
    })
  }
  const press = (key: string) => fireEvent.keyDown(text, { key })
  const paste = (html: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.assign(event, { clipboardData: { files: [], getData: (name: string) => (name === 'text/html' ? html : ''), setData: () => undefined, clearData: () => undefined } })
    act(() => { text.dispatchEvent(event) })
  }
  const give = (...files: File[]) => fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files } })
  return { onChange, text, editor, select, goTo, type, press, paste, give, container, unmount, last: () => onChange.mock.lastCall?.[0] }
}

/** An app whose upload ends when the test says so. */
function slowly() {
  const signals: AbortSignal[] = []
  const answers: ((file: HostFile) => void)[] = []
  const host: BlockEditorHost = {
    uploadFile: (_, { signal }) => {
      signals.push(signal)
      return new Promise((resolve) => { answers.push(resolve) })
    },
  }
  const arrive = (file = PICTURE) => act(async () => { answers.at(-1)!(file) })
  return { host, arrive, isStopped: () => signals.at(-1)?.aborted }
}

const uploading = (file = PICTURE): BlockEditorHost => ({ uploadFile: () => Promise.resolve(file) })

describe('the media blocks', () => {
  it('open everything they write, without a change', async () => {
    const picture = make(image, { url: '/a.jpg', alt: 'A' }, { caption: 'One' })
    const { text, onChange } = await open(all(
      picture,
      make(gallery, { columns: 2 }, { caption: 'All' }, [picture, picture]),
      make(audio, { src: '/a.mp3' }), make(video, { src: '/a.mp4', poster: '/a.jpg' }),
      make(file, { href: '/a.pdf', displayPreview: true }, { fileName: 'A', downloadButtonText: 'Download' }),
      make(cover, { url: '/a.jpg', dimRatio: 50 }, {}, [p('in')]), make(cover, { url: '/a.mp4', backgroundType: 'video', dimRatio: 50 }, {}, [p('in')]),
      make(mediaText, { mediaUrl: '/a.jpg', mediaType: 'image' }, {}, [p('beside')]),
      make(icon, { icon: 'core/info' }), make(icon, { icon: 'core/unknown' }),
      make(playlist, {}, { caption: '' }, [make(playlistTrack, { src: '/a.mp3', title: 'A' })]),
    ))
    expect(text.querySelector('[data-closed]')).toBeNull()
    expect(text.querySelectorAll('[data-block]').length).toBeGreaterThanOrEqual(17)
    expect(text).toHaveTextContent('core/unknown')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('are in the list of blocks, but not a track without its playlist', async () => {
    await open('')
    // The list of the button has all of them. Behind "/" there are only the first few until somebody types.
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a block' })[0]!)
    const titles = screen.getAllByRole('option').map((option) => option.textContent ?? '')
    for (const title of ['Image', 'Gallery', 'Audio', 'Video', 'File', 'Cover', 'Media and text', 'Icon', 'Playlist']) expect(titles.some((shown) => shown.startsWith(title))).toBe(true)
    expect(titles.some((shown) => shown.startsWith('Track'))).toBe(false)
  })

  it('have no problem that a tool can find', async () => {
    const { container } = await open(all(make(image), make(image, { url: '/a.jpg', alt: 'A' }), make(audio, { src: '/a.mp3' }), make(cover, {}, {}, [p('in')])), { host: uploading() })
    expect(await axe(container)).toHaveNoViolations()
  })

  it('draw a border on the picture, and not on the caption around it', async () => {
    const { text } = await open(all(make(image, { url: '/a.jpg', style: { border: { radius: '10px' } } }, { caption: 'One' })))
    expect(text.querySelector('img')).toHaveStyle({ borderRadius: '10px' })
    expect(text.querySelector<HTMLElement>('[data-block="core/image"]')!.style.borderRadius).toBe('')
  })

  it('show a picture that stands in its address, and one that leads to a mail', async () => {
    const { text } = await open(all(make(image, { url: DATA, href: 'mailto:a@example.com', linkDestination: 'custom' }), make(cover, { url: DATA, dimRatio: 50 }, {}, [p('in')])))
    expect(text.querySelector('[data-closed]')).toBeNull()
    expect([...text.querySelectorAll('img')].map((picture) => picture.getAttribute('src'))).toEqual([DATA, DATA])
  })

  it('hide no picture without a description from the person who writes', async () => {
    const { text, onChange } = await open(all(make(image, { url: '/a.jpg' }), make(image, { url: '/a.jpg', isDecorative: true }), make(cover, { url: '/a.jpg', dimRatio: 50 }, {}, [p('in')])))
    expect(within(text).getAllByRole('img', { name: 'Picture without a description' })).toHaveLength(2)
    expect(within(text).getByRole('img', { name: 'Picture that is only decoration' })).toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keep the video of another site behind a cover, without drawing it, until there is another background', async () => {
    const content = all(make(cover, { url: 'https://example.com/watch', dimRatio: 50, backgroundType: 'embed-video' }, {}, [p('in')]))
    const { text, select, last } = await open(content)
    expect(content).toContain('<div class="wp-block-embed__wrapper">https://example.com/watch</div>')
    expect(screen.getByText('The page shows a video from another site here.')).toBeInTheDocument()
    expect(text.querySelector('.wp-block-embed, iframe')).toBeNull()
    select()
    fireEvent.click(await screen.findByRole('button', { name: 'Replace the background' }))
    fireEvent.click(screen.getByRole('button', { name: 'From an address' }))
    const field = screen.getByRole('textbox', { name: 'Address of the file' })
    fireEvent.change(field, { target: { value: '/b.jpg' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(last()).toBe(all(make(cover, { url: '/b.jpg', dimRatio: 50 }, {}, [p('in')])))
  })

  it('put a video of another site behind a cover, by its address', async () => {
    const { select, last } = await open(all(make(cover, { url: '/a.jpg', id: 3, alt: 'A', dimRatio: 50, hasParallax: true }, {}, [p('t')])))
    select()
    fireEvent.click(await screen.findByRole('button', { name: 'Replace the background' }))
    fireEvent.click(screen.getByRole('button', { name: 'From an address' }))
    const field = screen.getByRole('textbox', { name: 'Address of the file' })
    fireEvent.change(field, { target: { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(last()).toBe('<!-- wp:cover {"url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ","dimRatio":50,"backgroundType":"embed-video"} -->\n<div class="wp-block-cover"><figure class="wp-block-cover__video-background wp-block-cover__embed-background wp-block-embed"><div class="wp-block-embed__wrapper">https://www.youtube.com/watch?v=dQw4w9WgXcQ</div></figure><span aria-hidden="true" class="wp-block-cover__background has-background-dim"></span><div class="wp-block-cover__inner-container"><!-- wp:paragraph -->\n<p>t</p>\n<!-- /wp:paragraph --></div></div>\n<!-- /wp:cover -->')
  })

  it('take a picture from the site of a video as a picture', async () => {
    const { last } = await open(all(make(cover)))
    fireEvent.click(screen.getByRole('button', { name: 'From an address' }))
    const field = screen.getByRole('textbox', { name: 'Address of the file' })
    fireEvent.change(field, { target: { value: 'https://img.youtube.com/vi/dQw4w9WgXcQ/0.jpg' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(last()).toContain('src="https://img.youtube.com/vi/dQw4w9WgXcQ/0.jpg"')
    expect(last()).not.toContain('embed-video')
  })

  it('draw the shadow and the shape of a video on the video', async () => {
    const { text } = await open(all(make(video, { src: '/a.mp4', width: 320, height: 180, style: { shadow: '1px 1px 2px red' } })))
    const { style } = text.querySelector('video')!
    expect(style.boxShadow).toContain('1px 1px 2px')
    expect(style.aspectRatio).toBe('320 / 180')
    expect(text.querySelector<HTMLElement>('[data-block="core/video"]')!.style.boxShadow).toBe('')
  })

  it('load no address that could run something', async () => {
    const marker = '<!-- wp:playlist-track {"src":"javascript:alert(1)"} /-->'
    const { text } = await open(`<!-- wp:playlist {"caption":""} -->\n<figure class="wp-block-playlist"><ol class="wp-block-playlist__tracklist wp-block-playlist__tracklist-show-numbers">${marker}</ol></figure>\n<!-- /wp:playlist -->`)
    expect(text.innerHTML).not.toContain('javascript:')
  })
})

describe('the choice of a file', () => {
  it('uploads a picture as one step that undo takes back', async () => {
    const { give, last, onChange } = await open(all(make(image)), { host: uploading() })
    give(photo())
    await waitFor(() => expect(last()).toBe(all(make(image, { url: '/files/lake.jpg', id: 7, alt: 'A lake', sizeSlug: 'full', linkDestination: 'none' }, { caption: 'Early &lt;3' }))))
    expect(onChange).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(last()).toBe(all(make(image)))
  })

  it('takes a dropped file once, and the editor does not take it too', async () => {
    const uploadFile = vi.fn(() => Promise.resolve(PICTURE))
    const { container, last } = await open(all(make(image)), { host: { uploadFile } })
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.assign(drop, { dataTransfer: { types: ['Files'], files: [photo()], getData: () => '' }, clientX: 0, clientY: 0 })
    act(() => { container.querySelector('.blocks-ways')!.dispatchEvent(drop) })
    await waitFor(() => expect(readBlocks(last() ?? '').filter(({ name }) => name === 'core/image')).toHaveLength(1))
    expect(uploadFile).toHaveBeenCalledTimes(1)
  })

  it('says when an upload fails, and changes nothing', async () => {
    const { give, onChange } = await open(all(make(image)), { host: { uploadFile: () => Promise.reject(new Error('full')) } })
    give(photo())
    expect(await screen.findByText('A file did not arrive. Try it again.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload' })).toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('stops an upload', async () => {
    let signal: AbortSignal | undefined
    const { give, onChange } = await open(all(make(image)), { host: { uploadFile: (_, options) => { signal = options.signal; return new Promise(() => undefined) } } })
    give(photo())
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    expect(signal?.aborted).toBe(true)
    expect(screen.getByRole('button', { name: 'Upload' })).toHaveFocus()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('refuses a file of another kind', async () => {
    const uploadFile = vi.fn(() => Promise.resolve(PICTURE))
    const { give } = await open(all(make(image)), { host: { uploadFile } })
    give(new File(['x'], 'a.zip', { type: 'application/zip' }))
    expect(await screen.findByText('This block cannot show a file of this kind.')).toBeInTheDocument()
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it('takes an address of the web, and no other one', async () => {
    const { last, onChange } = await open(all(make(image)))
    expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'From the library' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'From an address' }))
    const field = screen.getByRole('textbox', { name: 'Address of the file' })
    fireEvent.change(field, { target: { value: 'mailto:a@example.com' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.getByText('Enter an address that starts with https:// or with /.')).toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: 'https://example.com/a.jpg' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(last()).toBe(all(make(image, { url: 'https://example.com/a.jpg', sizeSlug: 'large' })))
  })

  it('takes the large size from the library, and keeps the caption that is there', async () => {
    const file = { ...PICTURE, sizes: [{ name: 'large', title: 'Large', url: '/files/lake-1024.jpg' }] }
    const { select, last } = await open(all(make(image, { url: '/old.jpg', id: 3 }, { caption: 'Mine' })), { host: { chooseFiles: () => Promise.resolve([file]) } })
    select()
    fireEvent.click(await screen.findByRole('button', { name: 'Replace the picture' }))
    fireEvent.click(screen.getByRole('button', { name: 'From the library' }))
    await waitFor(() => expect(readBlocks(last() ?? '')[0]?.attributes).toMatchObject({ id: 7, sizeSlug: 'large' }))
    expect(last()).toContain('src="/files/lake-1024.jpg"')
    expect(last()).toContain('>Mine</figcaption>')
  })

  it('leads to the new file when the picture led to the old one', async () => {
    const { select, last } = await open(all(make(image, { url: '/old.jpg', href: '/old.jpg', linkDestination: 'media' })))
    select()
    fireEvent.click(await screen.findByRole('button', { name: 'Replace the picture' }))
    fireEvent.click(screen.getByRole('button', { name: 'From an address' }))
    const field = screen.getByRole('textbox', { name: 'Address of the file' })
    fireEvent.change(field, { target: { value: '/new.jpg' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(last()).toContain('<a href="/new.jpg"><img src="/new.jpg"')
  })

  it('lets a picture lead to a mail, and keeps the other words of its link', async () => {
    const { select, last, onChange } = await open(all(make(image, { url: '/a.jpg', href: '/b', rel: 'opener', linkDestination: 'custom' })))
    select()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const field = screen.getByRole('textbox', { name: 'Address or search', hidden: true })
    fireEvent.change(field, { target: { value: 'ftp://example.com' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.getByText(/^Enter the address of a page, a mail address/)).toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: 'me@example.com' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(last()).toContain('<a href="mailto:me@example.com" rel="opener">')
    fireEvent.click(screen.getByRole('switch', { name: 'Open in a new tab', hidden: true }))
    expect(last()).toContain('rel="opener noreferrer noopener"')
  })

  it('takes a picture away with its words', async () => {
    const { select, last } = await open(all(make(image, { url: '/a.jpg', alt: 'A', id: 3 }, { caption: 'One' })))
    select()
    fireEvent.click(await screen.findByRole('button', { name: 'Replace the picture' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(last()).toBe(all(make(image)))
  })
})

describe('a file on its way', () => {
  const ids = (content: string | undefined) => readBlocks(content ?? '').filter(({ name }) => name === 'core/image').map(({ attributes }) => attributes.id)

  it('finds its block after a move', async () => {
    const { host, arrive, isStopped } = slowly()
    const { give, select, last } = await open(all(make(image), p('below')), { host })
    give(photo())
    select()
    fireEvent.click(await screen.findByRole('button', { name: 'Move down' }))
    expect(readBlocks(last() ?? '').filter(({ name }) => name !== null).map(({ name }) => name)).toEqual(['core/paragraph', 'core/image'])
    expect(isStopped()).toBe(false)
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeInTheDocument()
    await arrive()
    expect(ids(last())).toEqual([7])
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
  })

  it('finds its block after the block around it moved', async () => {
    const { host, arrive, isStopped } = slowly()
    const { give, select, last } = await open(all(make(cover, { overlayColor: 'red' }, {}, [make(image)]), p('below')), { host })
    give(photo())
    select()
    fireEvent.click(await screen.findByRole('button', { name: 'Move down' }))
    expect(isStopped()).toBe(false)
    await arrive()
    const [first, second] = readBlocks(last() ?? '').filter(({ name }) => name !== null)
    expect(first?.name).toBe('core/paragraph')
    expect(second?.children[0]?.attributes.id).toBe(7)
  })

  it('keeps what somebody changed at its block meanwhile', async () => {
    const { host, arrive, isStopped } = slowly()
    const { give, editor, last } = await open(all(make(image)), { host })
    give(photo())
    act(() => setValues(editor, 0, { className: 'is-new' }))
    expect(isStopped()).toBe(false)
    await arrive()
    expect(readBlocks(last() ?? '')[0]?.attributes).toMatchObject({ id: 7, className: 'is-new' })
  })

  it('ends with its block, and does not go to the one behind it', async () => {
    const { host, arrive, isStopped } = slowly()
    const { give, editor, last } = await open(all(make(image), make(image)), { host })
    give(photo())
    act(() => editor.view.dispatch(editor.state.tr.delete(0, editor.state.doc.firstChild!.nodeSize)))
    expect(isStopped()).toBe(true)
    await arrive()
    expect(last()).toBe(all(make(image)))
  })

  it('stays with its block beside a copy of it', async () => {
    const { host, arrive, isStopped } = slowly()
    const { editor, container, select, last } = await open(all(make(image), p('below')), { host })
    const copy = () => act(() => { editor.view.dispatch(editor.state.tr.insert(editor.state.doc.firstChild!.nodeSize, editor.state.doc.firstChild!)) })
    copy()
    await waitFor(() => expect(container.querySelectorAll('input[type="file"]')).toHaveLength(2))
    fireEvent.change(container.querySelectorAll('input[type="file"]')[1]!, { target: { files: [photo()] } })
    select(editor.state.doc.firstChild!.nodeSize)
    fireEvent.click(await screen.findByRole('button', { name: 'Move down' }))
    copy()
    expect(isStopped()).toBe(false)
    await arrive()
    expect(ids(last())).toEqual([undefined, undefined, 7])
  })

  it('does not go to a copy when its block is gone', async () => {
    const { host, arrive, isStopped } = slowly()
    const { editor, container, give, last } = await open(all(make(image)), { host })
    const { firstChild } = editor.state.doc
    act(() => editor.view.dispatch(editor.state.tr.insert(firstChild!.nodeSize, firstChild!)))
    // The first of the two is drawn anew. Before that, the only field belongs to the second one.
    await waitFor(() => expect(container.querySelectorAll('input[type="file"]')).toHaveLength(2))
    give(photo())
    act(() => editor.view.dispatch(editor.state.tr.delete(0, firstChild!.nodeSize)))
    expect(isStopped()).toBe(true)
    await arrive()
    expect(ids(last())).toEqual([undefined])
  })

  it('ends when undo takes its block away', async () => {
    const { host, isStopped } = slowly()
    const { give, type, press } = await open('', { host })
    type('/image')
    await screen.findAllByRole('option')
    press('Enter')
    await screen.findByRole('button', { name: 'Upload' })
    give(photo())
    expect(isStopped()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(isStopped()).toBe(true)
  })

  it('ends when the text is opened as code', async () => {
    const { host, isStopped } = slowly()
    const { give } = await open(all(make(image)), { host })
    give(photo())
    expect(isStopped()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Edit as code' }))
    expect(isStopped()).toBe(true)
  })

  it('ends with the editor', async () => {
    const { host, isStopped } = slowly()
    const { give, unmount } = await open(all(make(image)), { host })
    give(photo())
    expect(isStopped()).toBe(false)
    unmount()
    await waitFor(() => expect(isStopped()).toBe(true))
  })

  it('reaches its block from the settings when another one is selected by then', async () => {
    const { host, arrive, isStopped } = slowly()
    const { give, select, goTo, last } = await open(all(make(video, { src: '/a.mp4' }), p('below')), { host })
    select()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    give(photo())
    goTo(-1)
    expect(isStopped()).toBe(false)
    await arrive()
    expect(last()).toContain('poster="/files/lake.jpg"')
  })
})

describe('the blocks', () => {
  it('add subtitles as WordPress does', async () => {
    const { select, last } = await open(all(make(video, { src: '/a.mp4' })), { host: uploading({ url: '/files/film-en.vtt', id: 520 }) })
    select()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const setting = screen.getByRole('group', { name: 'Add a text file', hidden: true })
    fireEvent.change(setting.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'film-en.vtt', { type: 'text/vtt' })] } })
    await waitFor(() => expect(last()).toContain('"tracks":[{"src":"/files/film-en.vtt","label":"film-en","srcLang":"en","kind":"subtitles","default":false,"id":520}]'))
    expect(last()).toContain('<track src="/files/film-en.vtt" label="film-en" srclang="en" kind="subtitles"/>')
  })

  it('start with one text at most', async () => {
    const tracks: Attributes[] = [{ src: '/a.vtt', label: 'A', default: true }, { src: '/b.vtt', label: 'B' }, { src: '/c.vtt', label: 'C' }]
    const { select, last } = await open(all(make(video, { src: '/a.mp4', tracks })))
    select()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(screen.getAllByRole('switch', { name: 'On from the start', hidden: true })[1]!)
    expect(readBlocks(last() ?? '')[0]?.attributes.tracks).toEqual([{ ...tracks[0], default: false }, { ...tracks[1], default: true }, tracks[2]])
  })

  it('put several pictures into a gallery at once', async () => {
    let count = 0
    const { give, last, onChange } = await open(all(make(gallery, { linkTo: 'none' })), { host: { uploadFile: () => Promise.resolve({ url: `/${count += 1}.jpg`, id: count }) } })
    give(photo(), photo())
    await waitFor(() => expect(readBlocks(last() ?? '')[0]?.children.map(({ attributes }) => attributes.id)).toEqual([1, 2]))
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('say in a gallery that one of several files did not arrive', async () => {
    let count = 0
    const uploadFile = () => ((count += 1) === 1 ? Promise.resolve(PICTURE) : Promise.reject(new Error('full')))
    const { give, last } = await open(all(make(gallery, { linkTo: 'none' })), { host: { uploadFile } })
    give(photo(), photo())
    await waitFor(() => expect(readBlocks(last() ?? '')[0]?.children).toHaveLength(1))
    expect(screen.getByText('A file did not arrive. Try it again.')).toBeInTheDocument()
  })

  it('give a new picture the size of its gallery', async () => {
    const file = { ...PICTURE, sizes: [{ name: 'medium', title: 'Medium', url: '/files/lake-300.jpg' }] }
    const { give, last } = await open(all(make(gallery, { linkTo: 'none', sizeSlug: 'medium' })), { host: uploading(file) })
    give(photo())
    await waitFor(() => expect(readBlocks(last() ?? '')[0]?.children[0]?.attributes.sizeSlug).toBe('medium'))
    expect(last()).toContain('src="/files/lake-300.jpg"')
  })

  it('give a playlist what the app knows about a sound', async () => {
    const { give, last } = await open(all(make(playlist, {}, { caption: '' })), { host: uploading({ url: '/a.mp3', id: 9, name: 'Rain', length: '0:41' }) })
    give(new File(['x'], 'a.mp3', { type: 'audio/mpeg' }))
    await waitFor(() => expect(readBlocks(last() ?? '')[0]?.children[0]?.attributes).toEqual({ id: 9, src: '/a.mp3', title: 'Rain', artist: 'Unknown artist', album: 'Unknown album', image: '', imageAlt: '', length: '0:41' }))
  })

  it('show a PDF only by name in the editor', async () => {
    const { give, last, container } = await open(all(make(file)), { host: uploading({ url: '/a.pdf', id: 4, name: 'Plan' }) })
    give(new File(['x'], 'a.pdf', { type: 'application/pdf' }))
    await waitFor(() => expect(readBlocks(last() ?? '')[0]?.attributes).toMatchObject({ id: 4, href: '/a.pdf', displayPreview: true }))
    expect(container.querySelector('object, iframe, embed')).toBeNull()
    expect(screen.getByText('The page shows the file here.')).toBeInTheDocument()
  })

  it('go from the line below a file to its name', async () => {
    const { goTo, press, editor, onChange } = await open(all(make(file, { href: '/a.zip' }, { fileName: 'A', downloadButtonText: 'Download' }), p('below')))
    goTo(-1)
    press('Backspace')
    expect(editor.state.selection.$from.parent.textContent).toBe('A')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('stay beside the picture with Enter in an empty line', async () => {
    const { goTo, press, last } = await open(all(make(mediaText, { mediaUrl: '/a.jpg', mediaType: 'image' }, {}, [p('one'), p()])))
    goTo(-1)
    press('Enter')
    expect(readBlocks(last() ?? '')[0]?.children).toHaveLength(3)
  })

  it('change the icon', async () => {
    const { select, last } = await open(all(make(icon, { icon: 'core/info' })))
    select()
    fireEvent.click(await screen.findByRole('button', { name: 'Choose an icon' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Star' }))
    expect(last()).toBe(all(make(icon, { icon: 'core/star-empty' })))
  })

  it('write on a picture, and lose no caption', async () => {
    const { select, last } = await open(all(make(image, { url: '/a.jpg', id: 3 }, { caption: 'One' })))
    select()
    fireEvent.click(await screen.findByRole('button', { name: 'Write on the picture' }))
    const [made] = readBlocks(last() ?? '')
    expect(made).toMatchObject({ name: 'core/cover', attributes: { url: '/a.jpg', id: 3, dimRatio: 50 } })
    expect(writeBlocks(made!.children)).toContain('>One</p>')
  })
})

describe('what they become', () => {
  const blocks = mediaBlocks()
  const turn = (block: Block, name: string) => blocks.find(({ type }) => type.name === block.name)?.turnsInto?.[name]?.(block) ?? null
  const picture = make(image, { url: '/a.jpg', id: 3 }, { caption: 'One' })

  it.each<[string, Block, string, string[]]>([
    ['a picture', picture, 'core/gallery', ['core/gallery']],
    ['a picture', picture, 'core/file', ['core/file']],
    ['a picture', picture, 'core/media-text', ['core/media-text']],
    ['a gallery', make(gallery, {}, { caption: 'All' }, [picture, picture]), 'core/image', ['core/image', 'core/image', 'core/paragraph']],
    ['a sound', make(audio, { src: '/a.mp3' }), 'core/playlist', ['core/playlist']],
    ['a playlist', make(playlist, {}, { caption: '' }, [make(playlistTrack, { src: '/a.mp3' })]), 'core/audio', ['core/audio']],
    ['a video', make(video, { src: '/a.mp4' }), 'core/cover', ['core/cover']],
    ['a cover', make(cover, { url: '/a.jpg' }, {}, [p(), p('in')]), 'core/image', ['core/image', 'core/paragraph']],
    ['media and text', make(mediaText, { mediaUrl: '/a.jpg', mediaType: 'image' }, {}, [p('in')]), 'core/columns', ['core/columns']],
  ])('turns %s into %s', (_, block, name, names) => {
    const made = turn(block, name)
    expect(made?.map((one) => one.name)).toEqual(names)
    // What it writes is read again as the same blocks.
    expect(readBlocks(writeBlocks(made ?? [])).filter((one) => one.name !== null).map((one) => one.name)).toEqual(names)
  })

  const linked = readBlocks('<!-- wp:image {"id":12,"sizeSlug":"large","linkDestination":"custom"} -->\n<figure class="wp-block-image size-large"><a class="k" href="https://example.com/go" target="_blank" rel="noreferrer noopener"><img src="https://example.com/blue-1024x640.png" alt="Blue" class="wp-image-12"/></a><figcaption class="wp-element-caption">Cap</figcaption></figure>\n<!-- /wp:image -->')[0]!

  it('makes a cover of a picture with a link as WordPress does', () => {
    expect(writeBlocks(turn(linked, 'core/cover') ?? [])).toBe('<!-- wp:cover {"url":"https://example.com/blue-1024x640.png","id":12,"alt":"Blue","dimRatio":50} -->\n<div class="wp-block-cover"><img class="wp-block-cover__image-background wp-image-12" alt="Blue" src="https://example.com/blue-1024x640.png" data-object-fit="cover"/><span aria-hidden="true" class="wp-block-cover__background has-background-dim"></span><div class="wp-block-cover__inner-container"><!-- wp:paragraph {"style":{"typography":{"textAlign":"center"}},"fontSize":"large"} -->\n<p class="has-text-align-center has-large-font-size">Cap</p>\n<!-- /wp:paragraph --></div></div>\n<!-- /wp:cover -->')
  })

  it('makes a file of a picture with a link as WordPress does', () => {
    expect(writeBlocks(turn(linked, 'core/file') ?? [])).toBe('<!-- wp:file {"id":12,"href":"https://example.com/blue-1024x640.png"} -->\n<div class="wp-block-file"><a href="https://example.com/blue-1024x640.png">Cap</a><a href="https://example.com/blue-1024x640.png" class="wp-block-file__button wp-element-button" download>Download</a></div>\n<!-- /wp:file -->')
  })

  it('leaves the link and the size of a picture behind beside words, but not its caption', () => {
    const made = writeBlocks(turn(linked, 'core/media-text') ?? [])
    expect(made).toContain('src="https://example.com/blue-1024x640.png"')
    expect(made).toContain('>Cap</p>')
    expect(made).not.toMatch(/example\.com\/go|large/)
  })

  it('puts no link of a caption into the link of a file', () => {
    const block = make(audio, { src: '/a.mp3' }, { caption: 'By <a href="/ann"><em>Ann</em></a>' })
    expect(writeBlocks(turn(block, 'core/file') ?? [])).toContain('<a href="/a.mp3">By <em>Ann</em></a>')
    expect(writeBlocks(turn(make(audio, { src: '/a.mp3' }), 'core/file') ?? []).match(/<a /g)).toHaveLength(1)
  })

  it('makes no file of a picture that stands in its address', () => {
    const block = make(image, { url: DATA })
    expect(turn(block, 'core/file')).toBeNull()
    expect(turn(block, 'core/cover')?.[0]?.attributes.url).toBe(DATA)
  })

  it('makes no picture of a cover with a video or only a color', () => {
    expect(turn(make(cover, { url: '/a.mp4', backgroundType: 'video' }, {}, [p('in')]), 'core/image')).toBeNull()
    expect(turn(make(cover, { overlayColor: 'red' }, {}, [p('in')]), 'core/image')).toBeNull()
  })
})

describe('pasted pictures', () => {
  it('keep their link and caption', async () => {
    const { paste, last } = await open('')
    paste('<figure><a href="https://example.com/"><img src="https://example.com/a.jpg" alt="A"></a><figcaption>One</figcaption></figure>')
    const [made] = readBlocks(last() ?? '')
    expect(made?.name).toBe('core/image')
    expect(last()).toContain('href="https://example.com/"')
    expect(last()).toContain('>One</figcaption>')
  })

  it('are a gallery when several stand in one figure', async () => {
    const { paste, last } = await open('')
    paste('<figure><img src="https://example.com/a.jpg"><img src="https://example.com/b.jpg"><figcaption>Both</figcaption></figure>')
    expect(readBlocks(last() ?? '')[0]).toMatchObject({ name: 'core/gallery', children: [{ name: 'core/image' }, { name: 'core/image' }] })
  })
})
