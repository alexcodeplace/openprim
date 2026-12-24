import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach, expect } from 'vitest'
import { toHaveNoViolations } from 'vitest-axe/dist/matchers.js'

expect.extend({ toHaveNoViolations })

configure({ reactStrictMode: false })

// jsdom has no Range layout. ProseMirror's real focus/scroll callbacks still run
// in these behavior tests; deterministic empty geometry supplies only that DOM gap.
if (typeof Range.prototype.getBoundingClientRect !== 'function') {
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: (): DOMRect => new DOMRect(),
  })
}
if (typeof Range.prototype.getClientRects !== 'function') {
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: (): DOMRectList => Object.assign([] as DOMRect[], { item: (): null => null }),
  })
}

// jsdom cannot scroll.
Element.prototype.scrollIntoView ??= () => undefined

// jsdom measures nothing, so nothing ever changes its size.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

afterEach(async () => {
  cleanup()
  // useEditor destroys on the next tick — wait so the next test does not see stale DOM
  await new Promise((resolve) => setTimeout(resolve, 10))
})
