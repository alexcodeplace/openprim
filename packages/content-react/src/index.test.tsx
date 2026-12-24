import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ContentEntry, EntryList, EntryQuery } from '@openprim/content'
import {
  ContentEditorForm,
  ContentEntryNotSavedError,
  isContentEntryNotSavedError,
  useAutosave,
  useContentEntry,
  useContentList,
  type ContentClient,
} from './index'

const FIXED = new Date('2024-06-01T12:00:00.000Z')

function makeEntry(overrides: Partial<ContentEntry> = {}): ContentEntry {
  return {
    id: 'entry-1',
    slug: 'hello-world',
    type: 'post',
    title: 'Hello',
    body: '<p>hi</p>',
    status: 'draft',
    visibility: 'public',
    publishedAt: null,
    author: 'author-1',
    terms: [],
    createdAt: FIXED,
    updatedAt: FIXED,
    parentId: null,
    menuOrder: 0,
    templateKey: null,
    excerpt: '',
    featuredMedia: null,
    commentStatus: 'open',
    pingStatus: 'open',
    passwordProtected: false,
    sticky: false,
    format: null,
    deletedAt: null,
    lastEditedBy: 'author-1',
    typeDefinitionRevision: 1,
    statusDefinitionRevision: 1,
    ...overrides,
  }
}

type FakeClient = ContentClient & { store: Map<string, ContentEntry>; listReject?: Error }

function createFakeClient(seed: ContentEntry[] = []): FakeClient {
  const store = new Map(seed.map((entry) => [entry.id, entry]))
  const change = async (id: string, values: Partial<ContentEntry>) => {
    const before = store.get(id)
    if (!before) throw new Error('not found')
    const after = { ...before, ...values, updatedAt: new Date(before.updatedAt.getTime() + 1) }
    store.set(id, after)
    return after
  }
  return {
    store,
    async list(query?: EntryQuery) {
      if (this.listReject) throw this.listReject
      return { items: [...store.values()].filter(({ type }) => !query?.types || query.types.includes(type)), nextCursor: null }
    },
    async create({ slug, type, title, body, visibility = 'public' }) {
      const entry = makeEntry({ id: `new-${store.size + 1}`, slug, type, title, body, visibility })
      store.set(entry.id, entry)
      return entry
    },
    async update(id, { slug, title, body, visibility }, { version }) {
      const before = store.get(id)
      if (before?.updatedAt.getTime() !== version.getTime()) throw new Error('somebody else saved it')
      return change(id, { slug: slug ?? before.slug, title: title ?? before.title, body: body ?? before.body, visibility: visibility ?? before.visibility })
    },
    publish: (id) => change(id, { status: 'published', publishedAt: FIXED }),
    schedule: (id, at) => change(id, { status: 'scheduled', publishedAt: at }),
    unpublish: (id) => change(id, { status: 'draft', publishedAt: null }),
    trash: (id) => change(id, { status: 'trashed' }),
    restore: (id) => change(id, { status: 'draft' }),
    async remove(id) { store.delete(id) },
  }
}

describe('useContentList', () => {
  it('loads the entries, and again on reload', async () => {
    const client = createFakeClient([makeEntry(), makeEntry({ id: 'entry-2', slug: 'second' })])
    const { result } = renderHook(() => useContentList(client, { types: ['post'] }))
    expect(result.current.loading).toBe(true)
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current).toMatchObject({ items: [{ id: 'entry-1' }, { id: 'entry-2' }], hasMore: false, error: null })

    await client.create({ slug: 'added', type: 'post', title: 'Added', body: '' })
    act(() => result.current.reload())
    await waitFor(() => expect(result.current.items).toHaveLength(3))
  })

  it('loads the next page, counts once, and starts again with another query', async () => {
    const list = vi.fn(async ({ cursor, withTotal, types }: EntryQuery = {}) => ({
      items: [makeEntry({ id: cursor ? 'second' : 'first', type: types?.[0] ?? 'post' })], nextCursor: cursor ? null : '1', ...(withTotal ? { total: 2, statusCounts: { draft: 2 } } : {}),
    }))
    const client: ContentClient = { ...createFakeClient(), list }
    const { result, rerender } = renderHook(({ types }) => useContentList(client, { types, withTotal: true }), { initialProps: { types: ['post'] } })
    await waitFor(() => expect(result.current).toMatchObject({ hasMore: true, total: 2, statusCounts: { draft: 2 } }))
    await act(() => result.current.loadMore())
    expect(result.current.items.map(({ id }) => id)).toEqual(['first', 'second'])
    expect(result.current).toMatchObject({ hasMore: false, total: 2 })
    expect(list.mock.calls).toEqual([[{ types: ['post'], withTotal: true }], [{ types: ['post'], cursor: '1' }]])
    rerender({ types: ['page'] })
    await waitFor(() => expect(result.current.items).toMatchObject([{ id: 'first', type: 'page' }]))
  })

  it('takes the first page from the server', () => {
    const list = vi.fn()
    const first = JSON.parse(JSON.stringify({ items: [makeEntry()], nextCursor: '1', total: 9 })) as EntryList
    const api = { ...createFakeClient(), list }
    const { result } = renderHook(() => useContentList(api, {}, { initialData: first }))
    expect(result.current).toMatchObject({ items: [makeEntry()], hasMore: true, total: 9, loading: false })
    expect(list).not.toHaveBeenCalled()
  })

  it('keeps an error instead of throwing', async () => {
    const client = createFakeClient()
    client.listReject = new Error('network down')
    const { result } = renderHook(() => useContentList(client))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.error?.message).toBe('network down')
    expect(result.current.items).toEqual([])
  })
})

describe('useContentEntry', () => {
  it('creates a new entry with the first save, and changes it after that', async () => {
    const client = createFakeClient()
    const { result } = renderHook(() => useContentEntry(client, null))
    const values = { slug: 'draft-post', type: 'post', title: 'Draft', body: '<p>x</p>' }
    await act(async () => { await result.current.save(values) })
    expect(result.current.entry).toMatchObject({ slug: 'draft-post', status: 'draft' })
    await act(async () => { await result.current.save({ ...values, title: 'Second' }) })
    expect(client.store.size).toBe(1)
    expect(result.current.entry?.title).toBe('Second')
  })

  it('sends the version that was on the screen', async () => {
    const seed = makeEntry(), client = createFakeClient([seed])
    const { result } = renderHook(() => useContentEntry(client, seed))
    await client.publish(seed.id)
    await act(async () => { await expect(result.current.save({ ...seed, title: 'Late' })).rejects.toThrow('somebody else') })
    expect(result.current).toMatchObject({ pending: false, error: { message: 'somebody else saved it' } })
    // Without a handler. An error that stays unhandled makes the whole test run fail.
    await act(async () => { void result.current.save({ ...seed, title: 'Late' }) })
  })

  it('shows the entry as it is after each action', async () => {
    const seed = makeEntry(), client = createFakeClient([seed])
    const { result } = renderHook(() => useContentEntry(client, seed))
    for (const [action, status] of [['publish', 'published'], ['unpublish', 'draft'], ['trash', 'trashed'], ['restore', 'draft']] as const) {
      await act(async () => { await result.current[action]() })
      expect(result.current.entry?.status).toBe(status)
    }
    await act(async () => { await result.current.schedule(new Date('2030-01-01T00:00:00.000Z')) })
    expect(result.current.entry?.status).toBe('scheduled')
    await act(async () => { await result.current.remove() })
    expect(result.current.entry).toBeNull()
    expect(client.store.size).toBe(0)
  })

  it('saves twice in a row as one entry, the second time with the version of the first', async () => {
    const client = createFakeClient()
    const { result } = renderHook(() => useContentEntry(client, null))
    const values = { slug: 'draft-post', type: 'post', title: 'Draft', body: '' }
    await act(async () => { await Promise.all([result.current.save(values), result.current.save({ ...values, title: 'Second' })]) })
    expect([...client.store.values()].map(({ title }) => title)).toEqual(['Second'])
    expect(result.current).toMatchObject({ entry: { title: 'Second' }, pending: false, error: null })
  })

  it('leaves a late answer to the entry that it belongs to', async () => {
    const one = makeEntry(), two = makeEntry({ id: 'entry-2', title: 'Two' }), client = createFakeClient([one, two])
    let answer!: () => void
    const publish = client.publish
    client.publish = async (id) => { await new Promise<void>((resolve) => { answer = resolve }); return publish(id) }
    const { result, rerender } = renderHook(({ entry }) => useContentEntry(client, entry), { initialProps: { entry: one } })
    let late!: Promise<ContentEntry>
    await act(async () => { late = result.current.publish() })
    rerender({ entry: two })
    expect(result.current).toMatchObject({ entry: { id: 'entry-2' }, pending: false })
    await act(async () => { answer(); await late })
    expect(result.current.entry).toMatchObject({ id: 'entry-2', status: 'draft' })
    await act(async () => { await result.current.save({ ...two, title: 'Changed' }) })
    expect(client.store.get('entry-1')).toMatchObject({ title: 'Hello', status: 'published' })
    expect(client.store.get('entry-2')?.title).toBe('Changed')
  })

  it('says so when there is nothing to publish yet', async () => {
    const api = createFakeClient()
    const { result } = renderHook(() => useContentEntry(api, null))
    let caught: unknown
    await act(async () => { await result.current.publish().catch((error: unknown) => { caught = error }) })
    expect(isContentEntryNotSavedError(caught)).toBe(true)
    expect((caught as ContentEntryNotSavedError).action).toBe('publish')
    expect(result.current.error).toBeInstanceOf(ContentEntryNotSavedError)
  })
})

describe('a client that passes on JSON', () => {
  /** What `(await fetch(…)).json()` gives. */
  const json = (entry: ContentEntry) => JSON.parse(JSON.stringify(entry)) as ContentEntry
  const published = makeEntry({ publishedAt: FIXED })

  it('gives real dates', async () => {
    const client: ContentClient = { ...createFakeClient(), list: async () => ({ items: [json(published)], nextCursor: null }), create: async () => json(published) }
    const list = renderHook(() => useContentList(client))
    await waitFor(() => expect(list.result.current.items).toEqual([published]))

    const one = renderHook(() => useContentEntry(client, null))
    await act(async () => { expect(await one.result.current.save({ slug: 'a', type: 'post', title: 'A', body: '' })).toEqual(published) })
    expect(one.result.current.entry).toEqual(published)

    const onSaved = vi.fn()
    render(<ContentEditorForm client={client} entry={null} onSaved={onSaved} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(published))
  })
})

describe('useAutosave', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('debounces value changes through idle → saving → saved', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const { result, rerender } = renderHook(
      ({ value }) => useAutosave(save, value, { delayMs: 1000 }),
      { initialProps: { value: 'seed' } },
    )

    expect(result.current.state).toBe('idle')
    vi.advanceTimersByTime(2000)
    expect(save).not.toHaveBeenCalled()

    rerender({ value: 'changed' })
    expect(result.current.state).toBe('idle')

    await act(async () => {
      vi.advanceTimersByTime(1000)
      await Promise.resolve()
    })

    expect(save).toHaveBeenCalledWith('changed')
    expect(result.current.state).toBe('saved')
  })

  it('sets error when save rejects', async () => {
    const save = vi.fn().mockRejectedValue(new Error('fail'))
    const { result, rerender } = renderHook(
      ({ value }) => useAutosave(save, value, { delayMs: 500 }),
      { initialProps: { value: 'start' } },
    )

    rerender({ value: 'next' })
    await act(async () => {
      vi.advanceTimersByTime(500)
      await Promise.resolve()
    })

    expect(result.current.state).toBe('error')
  })

  it('cancels a pending save on unmount', async () => {
    const save = vi.fn().mockResolvedValue(undefined)
    const { rerender, unmount } = renderHook(
      ({ value }) => useAutosave(save, value, { delayMs: 1000 }),
      { initialProps: { value: 'seed' } },
    )

    rerender({ value: 'pending' })
    vi.advanceTimersByTime(500)
    unmount()
    await act(async () => {
      vi.advanceTimersByTime(2000)
      await Promise.resolve()
    })

    expect(save).not.toHaveBeenCalled()
  })
})

describe('ContentEditorForm', () => {
  it('renders labeled fields and a RichTextEditor with aria-label', async () => {
    const client = createFakeClient()
    render(<ContentEditorForm client={client} entry={null} />)

    expect(screen.getByLabelText('Title')).toBeTruthy()
    expect(screen.getByLabelText('Slug')).toBeTruthy()
    expect(screen.getByLabelText('Type')).toBeTruthy()
    expect(screen.getByLabelText('Visibility')).toBeTruthy()
    expect(screen.getByLabelText('Body')).toBeTruthy()

    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Content body' })).toBeTruthy()
    })
  })

  it('leaves the text of an entry with a password alone when it was not shown', async () => {
    const seed = makeEntry({ passwordProtected: true, body: '' }), client = createFakeClient([seed])
    const update = vi.spyOn(client, 'update')
    render(<ContentEditorForm client={client} entry={seed} />)
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'New title' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('entry-1', { slug: 'hello-world', title: 'New title', visibility: 'public' }, { version: FIXED }))
  })

  it('creates an entry and tells the page', async () => {
    const client = createFakeClient()
    const createSpy = vi.spyOn(client, 'create')
    const onSaved = vi.fn()
    render(<ContentEditorForm client={client} entry={null} onSaved={onSaved} />)

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My title' } })
    fireEvent.change(screen.getByLabelText('Slug'), { target: { value: 'my-title' } })
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'page' } })
    fireEvent.change(screen.getByLabelText('Visibility'), { target: { value: 'members' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(createSpy).toHaveBeenCalled())
    expect(createSpy).toHaveBeenCalledWith({
      slug: 'my-title',
      type: 'page',
      title: 'My title',
      body: '',
      visibility: 'members',
    })
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(onSaved.mock.calls[0]?.[0]?.title).toBe('My title')
  })

  it('preserves an untouched empty controlled body instead of synthesizing editor markup', async () => {
    const client = createFakeClient()
    const createSpy = vi.spyOn(client, 'create')
    render(<ContentEditorForm client={client} entry={null} />)

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Empty body' } })
    fireEvent.change(screen.getByLabelText('Slug'), { target: { value: 'empty-body' } })
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'page' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(createSpy).toHaveBeenCalled())
    expect(createSpy.mock.calls[0]?.[0]?.body).toBe('')
  })

  it('shows the text of another entry, and saves nothing of the first into it', async () => {
    const one = makeEntry(), two = makeEntry({ id: 'entry-2', title: 'Two', slug: 'two' }), client = createFakeClient([one, two])
    const { rerender } = render(<ContentEditorForm client={client} entry={one} />)
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Not saved' } })
    rerender(<ContentEditorForm client={client} entry={two} />)
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Two')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(client.store.get('entry-2')?.updatedAt).not.toEqual(FIXED))
    expect(client.store.get('entry-2')).toMatchObject({ title: 'Two', slug: 'two' })
    expect(client.store.get('entry-1')?.title).toBe('Hello')
  })

  it('goes on with the entry that it has created', async () => {
    const client = createFakeClient(), onSaved = vi.fn()
    render(<ContentEditorForm client={client} entry={null} onSaved={onSaved} />)
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'First' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Second' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2))
    expect([...client.store.values()].map(({ title }) => title)).toEqual(['Second'])
  })

  it('changes the entry that was opened, but not its type', async () => {
    const seed = makeEntry(), client = createFakeClient([seed])
    render(<ContentEditorForm client={client} entry={seed} />)
    expect((screen.getByLabelText('Type') as HTMLInputElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'New title' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(client.store.get(seed.id)?.title).toBe('New title'))
  })
})
