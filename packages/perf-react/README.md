# @openprim/perf-react

Measures Core Web Vitals in your React app.

More on the package page: [openprim.net/packages/perf-react](https://openprim.net/packages/perf-react)

```sh
npm install @openprim/perf-react react react-dom
```

```tsx
import { WebVitalsBeacon } from '@openprim/perf-react'

export function App() {
  return <WebVitalsBeacon to="/api/vitals" />
}
```

Your server gets one request for each number, as JSON: `{ "name": "LCP", "value": 1840, "rating": "good", "path": "/orders" }`.

- The numbers are LCP, INP, CLS, FCP and TTFB. Most are ready when somebody leaves the page, and still arrive.
- `path` is the page where it began. What stands after `?` or `#` stays in the browser, because it can be private.
- `to` can also be a function: `<WebVitalsBeacon to={(metric) => analytics.track('speed', metric)} />`.
- Without React, call `reportWebVitals('/api/vitals')` once.
