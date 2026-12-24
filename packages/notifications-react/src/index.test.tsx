import { describe, it, expect } from 'vitest'
import * as api from './index.js'

describe('notifications-react barrel', () => {
  it('exports the public surface', () => {
    expect(typeof api.useNotifications).toBe('function')
    expect(typeof api.NotificationBell).toBe('function')
    expect(typeof api.NotificationList).toBe('function')
    expect(typeof api.httpInbox).toBe('function')
  })
})
