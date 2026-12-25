# @openprim/sandbox

## 0.1.1

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.

## 0.1.0

### Minor Changes

- fc76e38: New package: runs JavaScript that you don't trust, such as plugins and customer rules, with limits on work, memory, time and calls. `/node` runs it in worker threads, `/cloudflare` in Durable Objects, and `/quickjs` is the engine alone. `maxPlaces` limits how many plugins run at once on Node.
