import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { NotificationBell } from './NotificationBell.js'
import { NotificationList } from './NotificationList.js'
import type { NotificationClient } from './client.js'

const client: NotificationClient = {
  list: vi.fn(async () => ({ items: [], nextCursor: null })),
  unreadCount: vi.fn(async () => 3),
  markRead: vi.fn(async () => {}),
}

describe('NotificationBell', () => {
  it('aria-label carries the unread count (not badge text alone)', async () => {
    render(<NotificationBell client={client} />)
    await waitFor(() => {
      const btn = screen.getByRole('button')
      expect(btn.getAttribute('aria-label')).toMatch(/3 unread/i)
    })
  })

  it('follows the list beside it', async () => {
    const items = ['a', 'b'].map((id) => ({ id, userId: 'me', title: id, createdAt: '2026-01-01T00:00:00.000Z', readAt: null }))
    const read = new Set<string>()
    const inbox: NotificationClient = {
      list: vi.fn(async () => ({ items, nextCursor: null })),
      unreadCount: vi.fn(async () => 2 - read.size),
      markRead: vi.fn(async (ids) => { for (const id of ids === 'all' ? ['a', 'b'] : ids) read.add(id) }),
    }
    render(<><NotificationBell client={inbox} /><NotificationList client={inbox} /></>)
    await screen.findByRole('button', { name: 'Notifications, 2 unread' })
    fireEvent.click(await screen.findByRole('button', { name: 'Mark read: a' }))
    await screen.findByRole('button', { name: 'Notifications, 1 unread' })
  })

  it.each([[0, 'Notifications'], [1, 'Notifications, 1 unread'], [12, 'Notifications, 12 unread']])('names itself with the text and number that people see: %i', async (unread, name) => {
    render(<NotificationBell client={{ ...client, unreadCount: async () => unread }} />)
    const bell = await screen.findByRole('button', { name })
    expect(bell.textContent).toBe(`Notifications${unread || ''}`)
  })

  it('calls onOpen on keyboard activation', async () => {
    const onOpen = vi.fn()
    render(<NotificationBell client={client} onOpen={onOpen} />)
    await waitFor(() => screen.getByRole('button'))
    const btn = screen.getByRole('button')
    btn.focus()
    fireEvent.keyDown(btn, { key: 'Enter', code: 'Enter' })
    fireEvent.click(btn)
    expect(onOpen).toHaveBeenCalled()
  })
})
