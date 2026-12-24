import { useEffect } from 'react'
import type { Metric } from 'web-vitals'

export interface ReportedMetric {
  name: 'LCP' | 'INP' | 'CLS' | 'FCP' | 'TTFB'
  value: number
  rating: 'good' | 'needs-improvement' | 'poor'
  /** The page where it began. Without `?` and `#` and what follows, because private things can stand there. */
  path: string
}

/** The address of your server, or a function that gets each number. */
export type VitalsTarget = string | ((metric: ReportedMetric) => void)

export interface WebVitalsBeaconProps {
  to: VitalsTarget
}

let started = false

function send(to: VitalsTarget, metric: ReportedMetric): void {
  if (typeof to === 'function') to(metric)
  // The browser sends this also when the page closes. Most numbers are ready only then.
  else navigator.sendBeacon(to, new Blob([JSON.stringify(metric)], { type: 'application/json' }))
}

/** Starts to measure, and sends each number as it is ready. For a page without React. */
export async function reportWebVitals(to: VitalsTarget): Promise<void> {
  const path = window.location.pathname
  const report = ({ name, value, rating }: Metric) => send(to, { name, value, rating, path })
  const { onCLS, onFCP, onINP, onLCP, onTTFB } = await import('web-vitals')
  for (const measure of [onCLS, onFCP, onINP, onLCP, onTTFB]) measure(report)
}

/** Sends how fast this page was for the person in front of it. Put it on the page once. */
export function WebVitalsBeacon({ to }: WebVitalsBeaconProps): null {
  useEffect(() => {
    if (started) return
    started = true
    // Somebody can block the library. Then there is nothing to measure.
    reportWebVitals(to).catch(() => undefined)
  }, [to])
  return null
}
