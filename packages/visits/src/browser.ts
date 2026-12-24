import type { VisitMark, VisitReport } from './report.js'

export type { VisitMark, VisitReport }

export interface ReportVisitOptions {
  /** From `markPage` on your server. With null, for a page that can't be counted, nothing is sent. */
  mark: VisitMark | null
  /** Where `visitHandler` listens, such as `/api/visit`. */
  url: string
}

/** An app can go from page to page without loading them, and only the first one can begin a visit. */
let reported = false

function cameFrom(): Pick<VisitReport, 'arrived' | 'from'> {
  const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
  let host = ''
  try {
    host = new URL(document.referrer).host
  } catch {
    // Opened directly, or the other site doesn't say.
  }
  // Loading a page again or going back to it begins no visit either.
  const arrived = !reported && host !== location.host && (navigation?.type ?? 'navigate') === 'navigate'
  reported = true
  return { arrived, from: arrived ? new URLSearchParams(location.search).get('utm_source') || host : '' }
}

/** Runs once somebody looks at the page: not while a browser loads it in advance, or in a tab behind this one. */
function whenSeen(work: () => void): void {
  if ((document as { prerendering?: boolean }).prerendering) document.addEventListener('prerenderingchange', () => whenSeen(work), { once: true })
  else if (document.visibilityState === 'visible') work()
  else document.addEventListener('visibilitychange', () => whenSeen(work), { once: true })
}

/** Do Not Track, and Global Privacy Control, which came after it. */
const asksNotToBeTracked = () =>
  navigator.doNotTrack === '1' || (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true

/** Tells your own server, and nobody else, that the page was seen. It stores nothing in the browser. Call it once for each page. */
export function reportVisit({ mark, url }: ReportVisitOptions): void {
  if (!mark || navigator.webdriver || asksNotToBeTracked()) return
  whenSeen(() => {
    const report: VisitReport = { ...mark, ...cameFrom() }
    fetch(url, { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(report) }).catch(() => {
      // The visitor can't do anything about it.
    })
  })
}
