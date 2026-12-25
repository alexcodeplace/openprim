# @openprim/perf-react

## 0.2.1

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.

## 0.2.0

### Minor Changes

- 3a099c1: Send how fast your pages are to your server: `<WebVitalsBeacon to="/api/vitals" />`. It gets each number as JSON, also when somebody closes the page.
  
  | Before | After |
  |---|---|
  | `<WebVitalsBeacon reporter={{ report: (metric) => navigator.sendBeacon('/api/vitals', JSON.stringify(metric)) }} />` | `<WebVitalsBeacon to="/api/vitals" />`. The type of the body is `application/json` now |
  | `<WebVitalsBeacon reporter={{ report: (metric) => … }} />` | `<WebVitalsBeacon to={(metric) => …} />` |
  | `reportWebVitals(reporter)` | `reportWebVitals('/api/vitals')`, or with a function |
  | `metric.route`, with `?` and `#` | `metric.path`, without them |
  | the types `VitalsReporter` and `{ reporter: VitalsReporter }` | `VitalsTarget`, a text or a function |
  | `npm install @openprim/perf-react web-vitals` | `npm install @openprim/perf-react` |

## 0.1.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.1

#### Patch Changes

- 801cad3: Preserve adopter compatibility while validating the modernization against newer peer majors: Google GenAI 1/2, Cloudflare Workers types 4/5, ioredis 5/6, Postmark 4/5, and web-vitals 4-6. The implementation remains compatible with both the previous supported peer line and the newly tested line instead of forcing an unnecessary breaking peer floor.

### 0.1.0

#### Minor Changes

- 6f031c3: Publish the instant-load primitives set and prove the shipped GitHub Packages artifacts resolve for adopters.

  `ui-primitives` ships the `/virtual` entrypoint for virtualized lists.

  `query-react` ships the `persist`, `prefetch`, `optimistic`, and `broadcast` subpaths used by instant-load adoption.

  `perf-react` ships the web-vitals beacon used by the install proof harness.
