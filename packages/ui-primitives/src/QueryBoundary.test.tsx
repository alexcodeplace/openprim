import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { hydrateRoot } from 'react-dom/client'
import { renderToStaticMarkup, renderToString } from 'react-dom/server'
import { QueryBoundary, type ListLike, type LoadLike, type QueryLike } from './QueryBoundary'

function query(overrides: Partial<QueryLike<string>> = {}): QueryLike<string> {
  return {
    data: undefined,
    isPending: false,
    isError: false,
    refetch: () => {},
    ...overrides,
  }
}

describe('QueryBoundary', () => {
  it('shows the skeleton (guarded) when there is no data and the query is pending', () => {
    vi.useFakeTimers()
    render(
      <QueryBoundary query={query({ isPending: true })} skeleton={<div>Loading rows</div>}>
        {(data) => <div>{data}</div>}
      </QueryBoundary>,
    )

    expect(screen.queryByText('Loading rows')).toBeNull()
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(screen.getByText('Loading rows')).toBeTruthy()
    vi.useRealTimers()
  })

  it('renders the default errorFallback with a working retry when there is no data and the query errors', () => {
    const retry = vi.fn()

    render(
      <QueryBoundary query={query({ isError: true, error: new Error('boom'), refetch: retry })}>
        {(data) => <div>{data}</div>}
      </QueryBoundary>,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('boom')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('leaves the focus where it is, and takes it only from a button that is gone', () => {
    const failed = query({ isError: true, error: new Error('boom') })
    const page = (value: QueryLike<string>) => <><input aria-label="Search" /><QueryBoundary query={value}>{(data) => <div>{data}</div>}</QueryBoundary></>
    const { rerender } = render(page(query({ isPending: true })))
    screen.getByRole('textbox').focus()
    rerender(page(failed))
    rerender(page({ ...failed }))
    expect(screen.getByRole('textbox')).toHaveFocus()

    screen.getByRole('button', { name: 'Try again' }).focus()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    rerender(page(query({ isPending: true })))
    rerender(page(query({ data: 'Settled rows' })))
    expect(screen.getByText('Settled rows').parentElement).toHaveFocus()
  })

  it('renders data and mounts RefreshSignal while a background refetch of fresh data is in flight', () => {
    render(
      <QueryBoundary query={query({ data: 'Settled rows', isFetching: true, isStale: true })}>
        {(data) => <span>{data}</span>}
      </QueryBoundary>,
    )

    expect(screen.getByText('Settled rows')).toBeTruthy()
    expect(screen.getByTestId('refresh-signal')).toHaveAttribute('data-variant', 'refreshing')
  })

  it('marks the boundary aria-busy while fetching', () => {
    const { container } = render(
      <QueryBoundary query={query({ data: 'Settled rows', isFetching: true, isStale: true })}>
        {(data) => <span>{data}</span>}
      </QueryBoundary>,
    )
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy()
  })

  it('shows the offline affordance instead of a live-refresh hint when the query is paused', () => {
    render(
      <QueryBoundary
        query={query({ data: 'Settled rows', isFetching: true, isStale: true, isPaused: true })}
      >
        {(data) => <span>{data}</span>}
      </QueryBoundary>,
    )

    expect(screen.getByText('Showing cached data')).toBeTruthy()
    expect(screen.queryByTestId('refresh-signal')).toBeNull()
  })

  it('4th state — keeps stale data visible AND surfaces the failing-refetch affordance, never swallowing it', () => {
    const retry = vi.fn()
    render(
      <QueryBoundary
        query={query({ data: 'Settled rows', isError: true, error: new Error('offline'), refetch: retry })}
      >
        {(data) => <span>{data}</span>}
      </QueryBoundary>,
    )

    expect(screen.getByText('Settled rows')).toBeTruthy()
    expect(screen.getByText('offline')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('falls back to isFetching+data when isStale is absent (non-TanStack hook), so the SWR hint is not dead', () => {
    render(
      <QueryBoundary query={query({ data: 'Settled rows', isFetching: true })}>
        {(data) => <span>{data}</span>}
      </QueryBoundary>,
    )
    expect(screen.getByTestId('refresh-signal')).toBeTruthy()
  })

  it('takes your words for new data and for a lost connection', async () => {
    const texts = { updated: 'aktualisiert', offline: 'Keine Verbindung' }
    const show = (query: object) => <QueryBoundary query={{ data: 'Bestellung', loading: false, error: null, ...query }} texts={texts}>{(data) => <p>{data}</p>}</QueryBoundary>
    const { rerender } = render(show({ loading: true }))
    rerender(show({ loading: false }))
    expect(await screen.findByText('aktualisiert')).toHaveAttribute('role', 'status')
    rerender(<QueryBoundary query={{ data: 'Bestellung', isPending: false, isError: false, isPaused: true, refetch: () => {} }} texts={texts}>{(data) => <p>{data}</p>}</QueryBoundary>)
    expect(screen.getByText('Keine Verbindung')).toBeTruthy()
  })

  it('announces "updated" via the polite live region on a fetch to settle transition', async () => {
    const { rerender } = render(
      <QueryBoundary query={query({ data: 'Settled rows', isFetching: true, isStale: true })}>
        {(data) => <span>{data}</span>}
      </QueryBoundary>,
    )

    rerender(
      <QueryBoundary query={query({ data: 'Settled rows', isFetching: false, isStale: false })}>
        {(data) => <span>{data}</span>}
      </QueryBoundary>,
    )

    expect(await screen.findByText('updated')).toBeTruthy()
  })

  it('SSR: gates cache-derived content behind mount so the server render never disagrees with cached-client state', () => {
    const html = renderToStaticMarkup(
      <QueryBoundary query={query({ data: 'Cached rows' })} skeleton={<div>Loading rows</div>}>
        {(data) => <div>{data}</div>}
      </QueryBoundary>,
    )

    expect(html).not.toContain('Cached rows')
  })

  it('begins with the HTML of the server, whatever the browser has in its cache', async () => {
    const page = (value: QueryLike<string>) => <QueryBoundary query={value}>{(data) => <div>{data}</div>}</QueryBoundary>
    const container = document.body.appendChild(document.createElement('div'))
    container.innerHTML = renderToString(page(query({ isPending: true })))
    const complaint = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onRecoverableError = vi.fn()
    let root!: ReturnType<typeof hydrateRoot>
    await act(async () => { root = hydrateRoot(container, page(query({ data: 'Cached rows', isPaused: true })), { onRecoverableError }) })
    expect(container).toHaveTextContent('Cached rows')
    expect([complaint.mock.calls, onRecoverableError.mock.calls]).toEqual([[], []])
    complaint.mockRestore()
    act(() => root.unmount())
    container.remove()
  })

  it('takes null from TanStack Query as an answer', () => {
    render(<QueryBoundary query={{ data: null, isPending: false, isError: false, refetch: () => {} }}>{(data) => <div>{String(data)}</div>}</QueryBoundary>)
    expect(screen.getByText('Nothing here yet.')).toBeTruthy()
  })

  it('takes what useLoad gives back, and null means that there is nothing', () => {
    const reload = vi.fn()
    const boundary = (state: Partial<LoadLike<string>>) => (
      <QueryBoundary query={{ data: undefined, loading: false, error: null, reload, ...state }} title="Order" empty="No such order.">
        {(data) => <div>{data}</div>}
      </QueryBoundary>
    )
    const { rerender, container } = render(boundary({ loading: true }))
    expect(screen.getByRole('status')).toHaveTextContent('Order: loading…')
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy()

    rerender(boundary({ error: new Error('You may not do this.') }))
    expect(screen.getByRole('alert')).toHaveTextContent("Order couldn't loadYou may not do this.")
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(reload).toHaveBeenCalledOnce()

    rerender(boundary({ data: 'No. 7', loading: true }))
    expect(screen.getByText('No. 7')).toBeTruthy()
    rerender(boundary({ data: null }))
    expect(screen.getByText('No such order.')).toBeTruthy()
  })

  it('is there in the HTML of the server when the server has loaded it', () => {
    const html = renderToStaticMarkup(<QueryBoundary query={{ data: 'No. 7', loading: false, error: null }}>{(data) => <b>{data}</b>}</QueryBoundary>)
    expect(html).toContain('No. 7')
  })

  it('takes a list, with a button for the next page', () => {
    const loadMore = vi.fn()
    const boundary = (state: Partial<ListLike<string[]>>) => (
      <QueryBoundary query={{ items: [], loading: false, error: null, hasMore: false, loadMore, ...state }}>
        {(items) => <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul>}
      </QueryBoundary>
    )
    const { rerender } = render(boundary({ loading: true }))
    expect(screen.queryByRole('list')).toBeNull()
    rerender(boundary({ items: ['a', 'b'], hasMore: true }))
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(loadMore).toHaveBeenCalledOnce()
    rerender(boundary({ items: ['a', 'b'], hasMore: true, loadingMore: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(loadMore).toHaveBeenCalledOnce()
    rerender(boundary({ items: ['a', 'b'], hasMore: true, error: new Error('offline') }))
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByRole('alert')).toHaveTextContent('offline')
    rerender(boundary({ items: ['a', 'b', 'c'] }))
    expect(screen.queryByRole('button')).toBeNull()
    rerender(boundary({}))
    expect(screen.getByRole('list')).toBeEmptyDOMElement()
  })
})
