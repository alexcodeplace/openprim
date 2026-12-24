import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { NotificationList } from './NotificationList.js'
import type { NotificationClient } from './client.js'
import type { NotificationRecord } from '@openprim/notifications/inbox'

function rec(id: string): NotificationRecord {
  return { id, userId: 'me', title: `title-${id}`, createdAt: '2026-01-01T00:00:00.000Z', readAt: null }
}

describe('NotificationList', () => {
  it('renders item titles as accessible content', async () => {
    const client: NotificationClient = { list: vi.fn(async () => ({ items: [rec('a')], nextCursor: null })), unreadCount: vi.fn(async () => 1), markRead: vi.fn(async () => {}) }
    render(<NotificationList client={client} />)
    await waitFor(() => expect(screen.getByText('title-a')).toBeTruthy())
  })

  it('shows emptyState when no items', async () => {
    const client: NotificationClient = { list: vi.fn(async () => ({ items: [], nextCursor: null })), unreadCount: vi.fn(async () => 0), markRead: vi.fn(async () => {}) }
    render(<NotificationList client={client} emptyState={<div>nothing here</div>} />)
    await waitFor(() => expect(screen.getByText('nothing here')).toBeTruthy())
  })

  it('shows a "Load more" affordance only when a next cursor exists, and loadMore appends', async () => {
    const list = vi.fn()
      .mockResolvedValueOnce({ items: [rec('a')], nextCursor: 'c1' })
      .mockResolvedValueOnce({ items: [rec('b')], nextCursor: null })
    const client: NotificationClient = { list, unreadCount: vi.fn(async () => 1), markRead: vi.fn(async () => {}) }
    render(<NotificationList client={client} />)
    const more = await screen.findByRole('button', { name: 'Load more' })
    fireEvent.click(more)
    await waitFor(() => expect(screen.getByText('title-b')).toBeTruthy())
    // last page had no cursor → affordance gone
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('renders no "Load more" affordance when the first page has no cursor', async () => {
    const client: NotificationClient = { list: vi.fn(async () => ({ items: [rec('a')], nextCursor: null })), unreadCount: vi.fn(async () => 1), markRead: vi.fn(async () => {}) }
    render(<NotificationList client={client} />)
    await waitFor(() => expect(screen.getByText('title-a')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('says that loading failed, not that there is nothing, and tries again', async () => {
    const list = vi.fn<NotificationClient['list']>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ items: [rec('a')], nextCursor: null })
    const client: NotificationClient = { list, unreadCount: vi.fn(async () => 1), markRead: vi.fn(async () => {}) }
    render(<NotificationList client={client} emptyState={<div>nothing here</div>} />)
    expect((await screen.findByRole('alert')).textContent).toBe("Your notifications couldn't be loaded.")
    expect(screen.queryByText('nothing here')).toBeNull()
    const tryAgain = screen.getByRole('button', { name: 'Try again' })
    tryAgain.focus()
    fireEvent.click(tryAgain)
    const item = await screen.findByText('title-a')
    // The keyboard stays at the list, and doesn't start again at the top of the page.
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement?.contains(item)).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says that "Mark read" failed, until it works', async () => {
    // An error that nobody handles makes the whole test run fail.
    const markRead = vi.fn<NotificationClient['markRead']>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue()
    const client: NotificationClient = { list: vi.fn(async () => ({ items: [rec('a')], nextCursor: null })), unreadCount: vi.fn(async () => 1), markRead }
    render(<NotificationList client={client} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Mark read: title-a' }))
    expect((await screen.findByRole('alert')).textContent).toBe("That didn't work. Please try again.")
    expect(screen.getByText('title-a')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Mark read: title-a' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('has a polite (not assertive) live region', async () => {
    const client: NotificationClient = { list: vi.fn(async () => ({ items: [rec('a')], nextCursor: null })), unreadCount: vi.fn(async () => 1), markRead: vi.fn(async () => {}) }
    const { container } = render(<NotificationList client={client} />)
    await waitFor(() => expect(screen.getByText('title-a')).toBeTruthy())
    const live = container.querySelector('[aria-live]')
    expect(live?.getAttribute('aria-live')).toBe('polite')
  })
})
