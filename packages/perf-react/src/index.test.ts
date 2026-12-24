import React, { StrictMode } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Metric } from 'web-vitals'

const observers = vi.hoisted(() => ({ onCLS: vi.fn(), onFCP: vi.fn(), onINP: vi.fn(), onLCP: vi.fn(), onTTFB: vi.fn() }))
vi.mock('web-vitals', () => observers)
const measured = (metric: Partial<Metric>) => (observers.onCLS.mock.calls[0]?.[0] as (metric: Metric) => void)(metric as Metric)

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
  window.history.replaceState({}, '', '/')
})

describe('@openprim/perf-react', () => {
  it('sends each number to the address, without what stands after ? and #', async () => {
    const sendBeacon = vi.fn<(url: string, body: Blob) => boolean>(() => true)
    vi.stubGlobal('navigator', { sendBeacon })
    window.history.replaceState({}, '', '/reset?token=secret#now')
    const { reportWebVitals } = await import('./index')
    await reportWebVitals('/api/vitals')
    for (const observer of Object.values(observers)) expect(observer).toHaveBeenCalledOnce()

    measured({ name: 'CLS', value: 0.01, rating: 'good' })
    const [url, body] = sendBeacon.mock.calls[0]!
    expect(url).toBe('/api/vitals')
    expect(body.type).toBe('application/json')
    const text = await new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.readAsText(body)
    })
    expect(JSON.parse(String(text))).toEqual({ name: 'CLS', value: 0.01, rating: 'good', path: '/reset' })
  })

  it('gives each number to a function', async () => {
    const { reportWebVitals } = await import('./index')
    const to = vi.fn()
    await reportWebVitals(to)
    measured({ name: 'CLS', value: 0.3, rating: 'poor' })
    expect(to).toHaveBeenCalledExactlyOnceWith({ name: 'CLS', value: 0.3, rating: 'poor', path: '/' })
  })

  it('measures once, also when it is on the page twice', async () => {
    const { WebVitalsBeacon } = await import('./index')
    const beacon = () => React.createElement(WebVitalsBeacon, { to: '/api/vitals' })
    const first = render(React.createElement(StrictMode, null, beacon()))
    expect(first.container.innerHTML).toBe('')
    await waitFor(() => expect(observers.onTTFB).toHaveBeenCalledTimes(1))
    first.unmount()
    render(beacon())
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (const observer of Object.values(observers)) expect(observer).toHaveBeenCalledTimes(1)
  })

  it('stays quiet when the numbers can not be measured', async () => {
    // An error that nobody catches makes the whole run fail.
    observers.onCLS.mockImplementationOnce(() => { throw new Error('blocked') })
    const { WebVitalsBeacon } = await import('./index')
    render(React.createElement(WebVitalsBeacon, { to: '/api/vitals' }))
    await waitFor(() => expect(observers.onCLS).toHaveBeenCalledOnce())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(observers.onFCP).not.toHaveBeenCalled()
  })
})
