---
"@openprim/perf-react": minor
---

Send how fast your pages are to your server: `<WebVitalsBeacon to="/api/vitals" />`. It gets each number as JSON, also when somebody closes the page.

| Before | After |
|---|---|
| `<WebVitalsBeacon reporter={{ report: (metric) => navigator.sendBeacon('/api/vitals', JSON.stringify(metric)) }} />` | `<WebVitalsBeacon to="/api/vitals" />`. The type of the body is `application/json` now |
| `<WebVitalsBeacon reporter={{ report: (metric) => … }} />` | `<WebVitalsBeacon to={(metric) => …} />` |
| `reportWebVitals(reporter)` | `reportWebVitals('/api/vitals')`, or with a function |
| `metric.route`, with `?` and `#` | `metric.path`, without them |
| the types `VitalsReporter` and `{ reporter: VitalsReporter }` | `VitalsTarget`, a text or a function |
| `npm install @openprim/perf-react web-vitals` | `npm install @openprim/perf-react` |
