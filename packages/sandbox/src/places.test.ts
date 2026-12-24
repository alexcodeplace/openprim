import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIMITS, never } from '../tests/trial.js'
import { limitPlaces } from './places.js'
import type { TextResult } from './text.js'

const answered: TextResult = { ok: true, json: '{"value":1}', log: [], cold: false }
const settle = () => vi.advanceTimersByTimeAsync(0)

/** Places whose runs end, and whose memory gets free, when the test says so. */
function openPlaces(most: number) {
  const running = new Map<string, (() => void)[]>()
  const closing: (() => void)[] = []
  let opened = 0
  const run = limitPlaces(most, (forget) => {
    opened += 1
    return {
      run: ({ place }) => new Promise((resolve) => {
        running.set(place, [...running.get(place) ?? [], () => resolve(answered)])
      }),
      close: () => forget(new Promise<void>((resolve) => { closing.push(resolve) })),
    }
  })
  return {
    start: (place: string) => run({ place, digest: 'a', limits: LIMITS, task: '{}' }, { code: never, call: never }),
    finish: (place: string) => {
      for (const end of running.get(place) ?? []) end()
      running.delete(place)
    },
    closing,
    opened: () => opened,
  }
}

describe('limitPlaces', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('says that it is busy when every place works for too long', async () => {
    const places = openPlaces(2)
    const first = places.start('a')
    void places.start('b')
    const third = places.start('c')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await third).toMatchObject({ ok: false, fault: 'sandbox', reason: 'busy' })
    expect(places.opened()).toBe(2)
    places.finish('a')
    expect(await first).toEqual(answered)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('closes a place that nobody uses, and opens the new one when its memory is free', async () => {
    const places = openPlaces(1)
    const first = places.start('a')
    const second = places.start('b')
    await settle()
    expect(places.closing).toHaveLength(0)
    places.finish('a')
    await first
    await settle()
    expect(places.closing).toHaveLength(1)
    expect(places.opened()).toBe(1)
    places.closing[0]?.()
    await settle()
    expect(places.opened()).toBe(2)
    places.finish('b')
    expect(await second).toEqual(answered)
  })

  it('lets more runs into a place that is there already', async () => {
    const places = openPlaces(1)
    const runs = [places.start('a'), places.start('a')]
    await settle()
    expect(places.opened()).toBe(1)
    places.finish('a')
    expect(await Promise.all(runs)).toEqual([answered, answered])
  })
})
