import { expect, it } from 'vitest'

it('does nothing when the main thread imports it', async () => {
  expect(Object.keys(await import('./node-thread.js'))).toEqual([])
})
