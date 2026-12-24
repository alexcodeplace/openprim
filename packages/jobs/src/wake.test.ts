import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JobRunnerDO, type DurableObjectAlarmContext } from './do-runner.js'
import {
  heldRetryDelayMs,
  isJobWakeError,
  JobWakeError,
  nextWakeAt,
  retryGate,
  type HeldRetryInput,
  type NextWakeInput,
  type StoredRetry,
  type WakeReport,
} from './wake.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.UTC(2030, 0, 1)
const LAST_ALARM = Date.UTC(2189, 0, 1)

const active: WakeReport = { state: 'active' }
const empty: WakeReport = { state: 'empty' }
const scheduled = (dueAt: number | Date): WakeReport => ({ state: 'scheduled', dueAt })
const invalidInput = (field: string) => expect.objectContaining({ name: 'JobWakeError', code: 'JOB_WAKE_INVALID_INPUT', field })

describe('nextWakeAt', () => {
  const next = (sources: NextWakeInput['sources'], rest: Partial<NextWakeInput> = {}) =>
    nextWakeAt({ now: NOW, periodMs: MINUTE, sources, ...rest })

  it('needs no wake when every source is empty', () => {
    expect(next([empty])).toBeNull()
    expect(next([empty, empty])).toBeNull()
    expect(next([empty], { maxIdleMs: undefined })).toBeNull()
  })

  it('uses the safety wake only when every source is empty', () => {
    expect(next([empty, empty], { maxIdleMs: DAY })).toBe(NOW + DAY)
    expect(next([empty, scheduled(NOW + 30 * DAY)], { maxIdleMs: DAY })).toBe(NOW + 30 * DAY)
    expect(next([empty, active], { maxIdleMs: 1_000 })).toBe(NOW + MINUTE)
  })

  it('wakes at the earliest due time, wherever it stands in the list', () => {
    expect(next([scheduled(NOW + 2 * HOUR), empty, scheduled(NOW + HOUR)])).toBe(NOW + HOUR)
    expect(next([scheduled(NOW + HOUR), empty, scheduled(NOW + 2 * HOUR)])).toBe(NOW + HOUR)
    expect(next([scheduled(new Date(NOW + HOUR))], { now: new Date(NOW) })).toBe(NOW + HOUR)
  })

  it('does not hold a due time back to the period', () => {
    expect(next([scheduled(NOW + 1_000)])).toBe(NOW + 1_000)
  })

  it('never answers a time before now', () => {
    expect(next([scheduled(NOW - HOUR)])).toBe(NOW)
    expect(next([scheduled(NOW)])).toBe(NOW)
  })

  it('wakes after the period while any source is active and nothing is due sooner', () => {
    expect(next([active])).toBe(NOW + MINUTE)
    expect(next([scheduled(NOW + HOUR), active, empty])).toBe(NOW + MINUTE)
  })

  it.each([['is active', active], ['cannot say', undefined]])('does not hold a due time back while another source %s', (_name, other) => {
    expect(next([other, scheduled(NOW + 1_000)])).toBe(NOW + 1_000)
    expect(next([scheduled(NOW + 1_000), other])).toBe(NOW + 1_000)
    expect(next([other, scheduled(NOW - HOUR)])).toBe(NOW)
  })

  it('counts a source that cannot say as pending work, never as idle', () => {
    expect(next([undefined])).toBe(NOW + MINUTE)
    expect(next([empty, undefined, scheduled(NOW + HOUR)], { maxIdleMs: DAY })).toBe(NOW + MINUTE)
    // An untyped caller: a hole in the list, and null.
    expect(next(new Array<WakeReport | undefined>(1))).toBe(NOW + MINUTE)
    expect(next([null as unknown as undefined])).toBe(NOW + MINUTE)
  })

  it('does not take an empty list for idleness', () => {
    expect(next([])).toBe(NOW + MINUTE)
    expect(next([], { maxIdleMs: DAY })).toBe(NOW + MINUTE)
  })

  it('answers only what setAlarm accepts: whole, positive and no later than 2189', () => {
    // A runtime that drops the fraction would wake just before the work is due.
    expect(next([scheduled(NOW + 0.25)])).toBe(NOW + 1)
    expect(next([active], { periodMs: 0.5 })).toBe(NOW + 1)
    expect(next([scheduled(0)], { now: 0 })).toBe(1)
    expect(next([active], { now: -HOUR })).toBe(1)
    expect(next([scheduled(new Date('9999-12-31T00:00:00Z'))])).toBe(LAST_ALARM)
    expect(next([scheduled(Number.MAX_VALUE)])).toBe(LAST_ALARM)
    expect(next([empty], { maxIdleMs: Number.MAX_VALUE })).toBe(LAST_ALARM)
    expect(next([active], { now: LAST_ALARM })).toBe(LAST_ALARM)
  })

  it.each<[string, Partial<Record<keyof NextWakeInput, unknown>>]>([
    ['now', { now: NaN }],
    ['now', { now: Infinity }],
    ['now', { now: new Date(NaN) }],
    ['now', { now: undefined }],
    ['now', { now: null }],
    ['now', { now: String(NOW) }],
    ['now', { now: LAST_ALARM + 1 }],
    ['periodMs', { periodMs: 0 }],
    ['periodMs', { periodMs: -1 }],
    ['periodMs', { periodMs: NaN }],
    ['periodMs', { periodMs: Infinity }],
    ['maxIdleMs', { maxIdleMs: 0 }],
    ['maxIdleMs', { maxIdleMs: NaN }],
    ['maxIdleMs', { maxIdleMs: null }],
    ['sources', { sources: undefined }],
    ['sources', { sources: active }],
    ['sources[0].dueAt', { sources: [{ state: 'scheduled', dueAt: Infinity }] }],
    ['sources[0].dueAt', { sources: [{ state: 'scheduled', dueAt: null }] }],
    ['sources[0].dueAt', { sources: [{ state: 'scheduled' }] }],
    ['sources[1]', { sources: [empty, { state: 'sleeping' }] }],
    ['sources[0]', { sources: [NOW] }],
    // A bad report is refused even where an earlier source already settles the answer.
    ['sources[2].dueAt', { sources: [active, undefined, { state: 'scheduled', dueAt: NaN }] }],
  ])('rejects an invalid %s (%o)', (field, input) => {
    expect(() => nextWakeAt({ now: NOW, periodMs: MINUTE, sources: [empty], ...input } as NextWakeInput)).toThrow(invalidInput(field))
  })

  it('rejects a missing input', () => {
    expect(() => nextWakeAt(undefined as unknown as NextWakeInput)).toThrow(invalidInput('input'))
  })
})

describe('heldRetryDelayMs', () => {
  const delay = (input: Partial<HeldRetryInput>) =>
    heldRetryDelayMs({ heldSince: NOW, now: NOW, baseMs: 2 * MINUTE, maxMs: DAY, ...input })

  it('waits as long as the work has been held, between the base and the maximum', () => {
    expect(delay({ now: NOW })).toBe(2 * MINUTE)
    expect(delay({ now: NOW + MINUTE })).toBe(2 * MINUTE)
    expect(delay({ now: NOW + 7 * MINUTE })).toBe(7 * MINUTE)
    expect(delay({ now: NOW + 3 * DAY })).toBe(DAY)
    expect(delay({ now: new Date(NOW + HOUR), heldSince: new Date(NOW) })).toBe(HOUR)
    expect(delay({ now: NOW + HOUR, deadlineAt: undefined })).toBe(HOUR)
  })

  it('doubles the wait from one recheck to the next without a stored counter', () => {
    const waits: number[] = []
    let now = NOW
    while (now < NOW + DAY) {
      const wait = delay({ now, baseMs: MINUTE, maxMs: 6 * HOUR })
      waits.push(wait / MINUTE)
      now += wait
    }
    // A flat minute would look 1,440 times in the same day.
    expect(waits).toEqual([1, 1, 2, 4, 8, 16, 32, 64, 128, 256, 360, 360, 360])
  })

  it('takes a hold that starts in the future as just begun', () => {
    expect(delay({ heldSince: NOW + DAY })).toBe(2 * MINUTE)
  })

  it('never waits past the deadline, not even for the base', () => {
    expect(delay({ now: NOW + HOUR, deadlineAt: NOW + 90 * MINUTE })).toBe(30 * MINUTE)
    expect(delay({ deadlineAt: new Date(NOW + 1_000) })).toBe(1_000)
    expect(delay({ now: NOW + HOUR, deadlineAt: NOW + DAY })).toBe(HOUR)
  })

  it('is 0 from the deadline on', () => {
    expect(delay({ now: NOW + HOUR, deadlineAt: NOW + HOUR })).toBe(0)
    expect(delay({ now: NOW + HOUR, deadlineAt: NOW })).toBe(0)
  })

  it('keeps now plus the delay within what an alarm can hold', () => {
    const forever = { baseMs: Number.MAX_VALUE, maxMs: Number.MAX_VALUE }
    expect(NOW + delay(forever)).toBe(LAST_ALARM)
    expect(NOW + delay({ ...forever, deadlineAt: Number.MAX_VALUE })).toBe(LAST_ALARM)
  })

  it.each<[string, Partial<Record<keyof HeldRetryInput, unknown>>]>([
    ['heldSince', { heldSince: NaN }],
    ['heldSince', { heldSince: null }],
    ['now', { now: Infinity }],
    ['now', { now: LAST_ALARM + 1 }],
    ['baseMs', { baseMs: 0 }],
    ['baseMs', { baseMs: NaN }],
    ['maxMs', { maxMs: undefined }],
    ['maxMs', { maxMs: Infinity }],
    ['maxMs', { baseMs: 1_000, maxMs: 999 }],
    ['deadlineAt', { deadlineAt: NaN }],
    ['deadlineAt', { deadlineAt: new Date(NaN) }],
    // Read as 0 it would answer "the deadline has passed".
    ['deadlineAt', { deadlineAt: null }],
  ])('rejects an invalid %s (%o)', (field, input) => {
    expect(() => delay(input as Partial<HeldRetryInput>)).toThrow(invalidInput(field))
  })

  it('accepts a maximum equal to the base, and rejects a missing input', () => {
    expect(delay({ now: NOW + DAY, baseMs: MINUTE, maxMs: MINUTE })).toBe(MINUTE)
    expect(() => heldRetryDelayMs(undefined as unknown as HeldRetryInput)).toThrow(invalidInput('input'))
  })
})

describe('retryGate', () => {
  it('lets the work run when no retry is stored', () => {
    expect(retryGate(undefined, NOW)).toEqual({ due: true, attempts: 0 })
    expect(retryGate(null, NOW)).toEqual({ due: true, attempts: 0 })
  })

  it('opens at the stored time and keeps the attempts made', () => {
    expect(retryGate({ attempts: 3, eligibleAt: NOW }, NOW)).toEqual({ due: true, attempts: 3 })
    expect(retryGate({ attempts: 3, eligibleAt: NOW - HOUR }, NOW)).toEqual({ due: true, attempts: 3 })
    expect(retryGate({ attempts: 3, eligibleAt: NOW + 1 }, NOW)).toEqual({ due: false, attempts: 3, eligibleAt: NOW + 1 })
    expect(retryGate({ attempts: 1, eligibleAt: new Date(NOW + HOUR) }, new Date(NOW))).toEqual({ due: false, attempts: 1, eligibleAt: NOW + HOUR })
  })

  it('answers an eligible time that setAlarm accepts', () => {
    expect(retryGate({ attempts: 1, eligibleAt: NOW + 0.5 }, NOW)).toEqual({ due: false, attempts: 1, eligibleAt: NOW + 1 })
    expect(retryGate({ attempts: 1, eligibleAt: Number.MAX_VALUE }, NOW)).toEqual({ due: false, attempts: 1, eligibleAt: LAST_ALARM })
    expect(retryGate({ attempts: 1, eligibleAt: -1 }, -2)).toEqual({ due: false, attempts: 1, eligibleAt: 1 })
  })

  it('keeps wakes for other work from running the retry early or growing its wait', () => {
    let stored: StoredRetry = { attempts: 2, eligibleAt: NOW + 4 * MINUTE }
    const retriedAt: number[] = []
    // The alarm wakes every ten seconds for something else, and the retry fails each time it runs.
    for (let now = NOW; now <= NOW + 15 * MINUTE; now += 10_000) {
      const gate = retryGate(stored, now)
      if (!gate.due) continue
      retriedAt.push(now)
      stored = { attempts: gate.attempts + 1, eligibleAt: now + MINUTE * 2 ** (gate.attempts + 1) }
    }
    expect(retriedAt).toEqual([NOW + 4 * MINUTE, NOW + 12 * MINUTE])
    expect(stored).toEqual({ attempts: 4, eligibleAt: NOW + 28 * MINUTE })
  })

  it.each<[string, unknown, unknown]>([
    ['now', undefined, NaN],
    ['now', undefined, undefined],
    ['stored', NOW, NOW],
    ['attempts', { attempts: -1, eligibleAt: NOW }, NOW],
    ['attempts', { attempts: 1.5, eligibleAt: NOW }, NOW],
    ['attempts', { attempts: NaN, eligibleAt: NOW }, NOW],
    ['attempts', { eligibleAt: NOW }, NOW],
    ['eligibleAt', { attempts: 1, eligibleAt: NaN }, NOW],
    ['eligibleAt', { attempts: 1, eligibleAt: null }, NOW],
    ['eligibleAt', { attempts: 1 }, NOW],
  ])('rejects an invalid %s', (field, stored, now) => {
    expect(() => retryGate(stored as StoredRetry, now as number)).toThrow(invalidInput(field))
  })
})

describe('isJobWakeError', () => {
  it('recognizes the error by its shape, also from another copy of the package', () => {
    const error = new JobWakeError('JOB_WAKE_INVALID_INPUT', 'now')
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toBe('JOB_WAKE_INVALID_INPUT: now')
    expect(isJobWakeError(error)).toBe(true)
    expect(isJobWakeError(Object.assign(new Error('copy'), { name: 'JobWakeError', code: 'JOB_WAKE_INVALID_INPUT', field: 'now' }))).toBe(true)
    expect(isJobWakeError(Object.assign(new Error('other'), { name: 'JobWakeError', code: 'OTHER', field: 'now' }))).toBe(false)
    expect(isJobWakeError(new TypeError('JOB_WAKE_INVALID_INPUT'))).toBe(false)
    expect(isJobWakeError(undefined)).toBe(false)
  })
})

describe('with JobRunnerDO', () => {
  type TimedJob = { id: string; dueAt: number }

  /** A clock that fires the stored alarm, clearing it first as the platform does, and records each wake. */
  function alarmClock() {
    let alarm: number | null = null
    const wakes: number[] = []
    const setAlarm = vi.fn(async (at: number | Date) => { alarm = typeof at === 'number' ? at : at.getTime() })
    const ctx: DurableObjectAlarmContext = { setAlarm, getAlarm: async () => alarm }
    const runUntil = async (end: number, runner: { alarm(): Promise<void> }) => {
      while (alarm !== null && alarm <= end) {
        if (wakes.length === 10_000) throw new Error('the runner wakes without end')
        vi.setSystemTime(Math.max(alarm, Date.now()))
        alarm = null
        wakes.push(Date.now())
        await runner.alarm()
      }
      vi.setSystemTime(end)
    }
    return { ctx, setAlarm, wakes, runUntil }
  }

  /** Runs one due job per wake. `plan` decides the next wake from the jobs that are left. */
  class TimedRunner extends JobRunnerDO {
    readonly ran: { id: string; at: number }[] = []
    constructor(ctx: DurableObjectAlarmContext, private jobs: readonly TimedJob[], private readonly plan: (jobs: readonly TimedJob[]) => number | null) {
      super(ctx, {})
    }
    protected override async runNext(): Promise<void> {
      const due = this.jobs.find(job => job.dueAt <= Date.now())
      if (!due) return
      this.jobs = this.jobs.filter(job => job !== due)
      this.ran.push({ id: due.id, at: Date.now() })
    }
    protected override async nextDueAt(): Promise<number | null> { return this.plan(this.jobs) }
    protected override async hasBacklog(): Promise<boolean> { return this.jobs.length > 0 }
  }

  const PERIOD = 1_500
  const flat = (jobs: readonly TimedJob[]) => (jobs.length > 0 ? Date.now() + PERIOD : null)
  const waking = (jobs: readonly TimedJob[]) => {
    const dueAt = Math.min(...jobs.map(job => job.dueAt))
    const report = jobs.length === 0 ? empty : dueAt <= Date.now() ? active : scheduled(dueAt)
    return nextWakeAt({ now: Date.now(), periodMs: PERIOD, sources: [report] })
  }

  beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('an idle runner sets no alarm', async () => {
    const clock = alarmClock()
    await new TimedRunner(clock.ctx, [], waking).alarm()
    expect(clock.setAlarm).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'nextWakeAt', plan: waking, wakes: 1 },
    // The control: the same harness counts every wake of a flat interval.
    { name: 'a flat interval', plan: flat, wakes: HOUR / PERIOD },
  ])('a job due in an hour causes $wakes wake(s) with $name', async ({ plan, wakes }) => {
    const clock = alarmClock()
    const runner = new TimedRunner(clock.ctx, [{ id: 'report', dueAt: NOW + HOUR }], plan)
    await runner.alarm()
    await clock.runUntil(NOW + DAY, runner)
    expect(runner.ran).toEqual([{ id: 'report', at: NOW + HOUR }])
    expect(clock.wakes).toHaveLength(wakes)
    expect(clock.setAlarm).toHaveBeenCalledTimes(wakes)
  })

  it('drains work that is due now at the period, then sleeps until the next due time', async () => {
    const clock = alarmClock()
    const runner = new TimedRunner(clock.ctx, [{ id: 'a', dueAt: NOW }, { id: 'b', dueAt: NOW }, { id: 'c', dueAt: NOW + HOUR }], waking)
    await runner.nudge()
    await clock.runUntil(NOW + DAY, runner)
    expect(runner.ran.map(job => job.id)).toEqual(['a', 'b', 'c'])
    expect(clock.wakes).toEqual([NOW, NOW + PERIOD, NOW + HOUR])
  })
})
