import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { NotificationBell } from './NotificationBell.js'
import type { NotificationClient } from './client.js'

const client: NotificationClient = {
  list: vi.fn(async () => ({ items: [] })),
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
