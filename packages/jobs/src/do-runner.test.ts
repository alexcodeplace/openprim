import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { JobRunnerDO, REARM_DELAY_MS, type DurableObjectAlarmContext, type JobEnvelope, type PulledJob, type QueuedJobsOptions } from './do-runner.js'
import { TerminalJobError, type JobHandler } from './index.js'

type Env = Record<string, never>

function okSchema() {
  return {
    '~standard': {
      version: 1 as const,
      vendor: 'test',
      validate: (value: unknown) => ({ value: value as { n: number } }),
    },
  }
}

/** Handlers that a test fills one by one. */
function testHandlers() {
  const handlers: Record<string, JobHandler> = {}
  return {
    handlers,
    register(type: string, schema: ReturnType<typeof okSchema>, run: (env: Env, data: { n: number }) => Promise<void>) {
      handlers[type] = { schema, run: (data) => run({}, data as { n: number }) }
    },
  }
}

const pulled = (job: JobEnvelope | undefined): PulledJob | null => job ? { id: 'job', ...job } : null

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { vi.restoreAllMocks() })

function fakeCtx(): DurableObjectAlarmContext & { alarmAt: () => number | null } {
  let alarm: number | null = null
  return {
    setAlarm: vi.fn(async (ts: number | Date) => {
      alarm = typeof ts === 'number' ? ts : ts.getTime()
    }),
    getAlarm: vi.fn(async () => alarm),
    alarmAt: () => alarm,
  }
}

class TestRunner extends JobRunnerDO {
  constructor(
    ctx: DurableObjectAlarmContext,
    registry: ReturnType<typeof testHandlers>,
    private queue: JobEnvelope[],
  ) {
    super(ctx, registry.handlers)
  }

  protected async pullNext(): Promise<PulledJob | null> {
    return pulled(this.queue.shift())
  }

  protected async hasBacklog(): Promise<boolean> {
    return this.queue.length > 0
  }
}

describe('idempotency in a runner', () => {
  const store = () => {
    const keys = new Set<string>()
    return { seen: async (key: string) => keys.has(key), mark: async (key: string) => { keys.add(key) } }
  }
  class KeyedRunner extends JobRunnerDO {
    constructor(private queue: JobEnvelope[], registry: ReturnType<typeof testHandlers>, opts: QueuedJobsOptions) { super(fakeCtx(), registry.handlers, opts) }
    protected async pullNext() { return pulled(this.queue.shift()) }
    protected async hasBacklog() { return this.queue.length > 0 }
  }
  async function run(ns: number[], opts: QueuedJobsOptions) {
    const ran: number[] = []
    const registry = testHandlers()
    registry.register('mail', okSchema(), async (_env, { n }) => { ran.push(n) })
    const runner = new KeyedRunner(ns.map((n) => ({ type: 'mail', payload: { n } })), registry, opts)
    for (const _ of ns) await runner.alarm()
    return ran
  }

  it('skips a job that has run when a function makes the key', async () => {
    const key = ({ payload }: JobEnvelope) => `mail:${(payload as { n: number }).n}`
    expect(await run([1, 2, 1], { idempotency: { key, store: store() } })).toEqual([1, 2])
  })
})

describe('with createJobs', () => {
  const later = () => new Date(Date.now() + 3_600_000)

  it('runs what is due and wakes for the next job', async () => {
    const [ctx, next] = [fakeCtx(), later()]
    const jobs = { run: vi.fn(async () => ({ done: 2, failed: 0 })), nextDue: async () => next }
    await new JobRunnerDO(ctx, jobs).alarm()
    expect(jobs.run).toHaveBeenCalledOnce()
    expect(ctx.alarmAt()).toBe(next.getTime())
  })

  it('sets no alarm when no job waits', async () => {
    const ctx = fakeCtx()
    await new JobRunnerDO(ctx, { run: async () => ({ done: 0, failed: 0 }), nextDue: async () => null }).alarm()
    expect(ctx.setAlarm).not.toHaveBeenCalled()
  })

  it('looks at once after a nudge, also when an alarm is set for later', async () => {
    const [ctx, next] = [fakeCtx(), later()]
    const runner = new JobRunnerDO(ctx, { run: async () => ({ done: 0, failed: 0 }), nextDue: async () => next })
    await runner.nudge(next)
    expect(ctx.alarmAt()).toBe(next.getTime())
    await runner.nudge()
    expect(ctx.alarmAt()).toBeLessThanOrEqual(Date.now())
  })

  it('asks again in a minute when the database is away', async () => {
    const ctx = fakeCtx()
    const away = async () => { throw new Error('away') }
    const before = Date.now()
    await expect(new JobRunnerDO(ctx, { run: away, nextDue: away }).alarm()).rejects.toThrow('away')
    expect(ctx.alarmAt()).toBeGreaterThanOrEqual(before + 60_000)
  })
})

describe('a job of your own queue', () => {
  async function outcome(run: () => Promise<void | { again: Date }>, type = 'a') {
    const onError = vi.fn()
    class OneJob extends JobRunnerDO {
      protected override async pullNext() { return { id: 'job-1', type, payload: { n: 1 }, attempt: 2 } }
    }
    const runner = new OneJob(fakeCtx(), { a: { schema: okSchema(), run } }, { onError })
    return { ended: await runner.alarm().then(() => 'over', (error: Error) => error.message), onError }
  }

  it('ends when it is done or when another try can not help, and throws for the rest', async () => {
    expect(await outcome(async () => {})).toMatchObject({ ended: 'over' })
    const terminal = await outcome(async () => { throw new TerminalJobError('never') })
    expect(terminal.ended).toBe('over')
    expect(terminal.onError).toHaveBeenCalledWith(expect.any(TerminalJobError), { id: 'job-1', type: 'a', attempt: 2, final: true })
    expect((await outcome(async () => { throw new Error('later') })).ended).toBe('later')
    expect((await outcome(async () => {}, 'unknown')).ended).toBe('there is no handler for this type')
    expect((await outcome(async () => ({ again: new Date() }))).ended).toContain('only createJobs or Cloudflare Queues')
  })
})

it('nudge sets alarm when none pending', async () => {
  const ctx = fakeCtx()
  const registry = testHandlers()
  const runner = new TestRunner(ctx, registry, [])
  await runner.nudge()
  expect(ctx.setAlarm).toHaveBeenCalledOnce()
  expect(ctx.alarmAt()).toBeTypeOf('number')
})

it('nudge is no-op when alarm already pending', async () => {
  const ctx = fakeCtx()
  await ctx.setAlarm(Date.now() + REARM_DELAY_MS)
  const registry = testHandlers()
  const runner = new TestRunner(ctx, registry, [])
  await runner.nudge()
  expect(ctx.setAlarm).toHaveBeenCalledOnce()
})

it('alarm re-arms when backlog remains', async () => {
  const ctx = fakeCtx()
  const registry = testHandlers()
  registry.register('a', okSchema(), async () => {})
  const runner = new TestRunner(ctx, registry, [
    { type: 'a', payload: { n: 1 } },
    { type: 'a', payload: { n: 2 } },
  ])
  const before = Date.now()
  await runner.alarm()
  expect(ctx.setAlarm).toHaveBeenCalledOnce()
  const scheduled = ctx.alarmAt()!
  expect(scheduled).toBeGreaterThanOrEqual(before + REARM_DELAY_MS - 50)
})

it('alarm does not re-arm when backlog is drained', async () => {
  const ctx = fakeCtx()
  const registry = testHandlers()
  registry.register('solo', okSchema(), async () => {})
  const runner = new TestRunner(ctx, registry, [{ type: 'solo', payload: { n: 1 } }])
  await runner.alarm()
  expect(ctx.setAlarm).not.toHaveBeenCalled()
})

it('alarm re-arms in finally when handler throws and backlog remains', async () => {
  const ctx = fakeCtx()
  const registry = testHandlers()
  registry.register('boom', okSchema(), async () => {
    throw new Error('transient')
  })
  const runner = new TestRunner(ctx, registry, [
    { type: 'boom', payload: { n: 1 } },
    { type: 'boom', payload: { n: 2 } },
  ])
  await expect(runner.alarm()).rejects.toThrow('transient')
  expect(ctx.setAlarm).toHaveBeenCalledOnce()
})

class DueRunner extends TestRunner {
  constructor(
    ctx: DurableObjectAlarmContext,
    registry: ReturnType<typeof testHandlers>,
    queue: JobEnvelope[],
    private due: number | null,
  ) {
    super(ctx, registry, queue)
  }

  protected override async nextDueAt(): Promise<number | null> {
    return this.due
  }
}

it('nudge(at) sets the alarm for a future due time, not now', async () => {
  const ctx = fakeCtx()
  const runner = new TestRunner(ctx, testHandlers(), [])
  const at = Date.now() + 3_600_000
  await runner.nudge(at)
  expect(ctx.alarmAt()).toBe(at)
})

it('nudge(at) moves a pending alarm earlier, never later', async () => {
  const ctx = fakeCtx()
  const runner = new TestRunner(ctx, testHandlers(), [])
  const later = Date.now() + 3_600_000
  await runner.nudge(later)
  await runner.nudge(later + 60_000)
  expect(ctx.alarmAt()).toBe(later)
  await runner.nudge(later - 60_000)
  expect(ctx.alarmAt()).toBe(later - 60_000)
  expect(ctx.setAlarm).toHaveBeenCalledTimes(2)
})

it('keeps the earliest due time when nudges overlap', async () => {
  const ctx = fakeCtx()
  const runner = new TestRunner(ctx, testHandlers(), [])
  const early = Date.now() + 60_000
  await Promise.all([runner.nudge(new Date(early)), runner.nudge(early + 60_000)])
  expect(ctx.alarmAt()).toBe(early)
})

it('continues scheduling after an alarm write fails', async () => {
  const ctx = fakeCtx()
  vi.mocked(ctx.setAlarm).mockRejectedValueOnce(new Error('storage unavailable'))
  const runner = new TestRunner(ctx, testHandlers(), [])
  const at = Date.now() + 60_000
  await expect(runner.nudge(at)).rejects.toThrow('storage unavailable')
  await runner.nudge(at)
  expect(ctx.alarmAt()).toBe(at)
})

it('preserves an earlier nudge while an alarm computes its next due time', async () => {
  const ctx = fakeCtx()
  let computingDue!: () => void
  const computing = new Promise<void>((resolve) => { computingDue = resolve })
  let finishDue!: (due: number) => void
  const due = new Promise<number>((resolve) => { finishDue = resolve })
  class PausedRunner extends TestRunner {
    protected override async nextDueAt(): Promise<number> {
      computingDue()
      return due
    }
  }
  const runner = new PausedRunner(ctx, testHandlers(), [])
  const early = Date.now() + 60_000
  const alarm = runner.alarm()
  await computing
  await runner.nudge(early)
  finishDue(early + 60_000)
  await alarm
  expect(ctx.alarmAt()).toBe(early)
})

it('with nextDueAt, alarm re-arms at the backlog\'s due time instead of polling every REARM_DELAY_MS', async () => {
  const ctx = fakeCtx()
  const registry = testHandlers()
  registry.register('a', okSchema(), async () => {})
  const due = Date.now() + 3_600_000
  const runner = new DueRunner(ctx, registry, [{ type: 'a', payload: { n: 1 } }], due)
  await runner.alarm()
  expect(ctx.setAlarm).toHaveBeenCalledOnce()
  expect(ctx.alarmAt()).toBe(due)
})

it('with nextDueAt returning null, alarm does not re-arm', async () => {
  const ctx = fakeCtx()
  const registry = testHandlers()
  registry.register('a', okSchema(), async () => {})
  const runner = new DueRunner(ctx, registry, [{ type: 'a', payload: { n: 1 } }, { type: 'a', payload: { n: 2 } }], null)
  await runner.alarm()
  expect(ctx.setAlarm).not.toHaveBeenCalled()
})

it('a due time already past re-arms at once', async () => {
  const ctx = fakeCtx()
  const registry = testHandlers()
  registry.register('a', okSchema(), async () => {})
  const before = Date.now()
  const runner = new DueRunner(ctx, registry, [{ type: 'a', payload: { n: 1 } }], before - 10_000)
  await runner.alarm()
  expect(ctx.alarmAt()).toBeGreaterThanOrEqual(before)
  expect(ctx.alarmAt()).toBeLessThan(before + REARM_DELAY_MS)
})

describe('back-off while nothing is ready, with maxIdleDelayMs()', () => {
  const START = Date.UTC(2026, 0, 1)
  const MINUTE = 60_000
  const HOUR = 3_600_000
  type Queued = { dueAt: number; job: JobEnvelope }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: START })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** The one stored alarm, which outlives an instance. `fire` clears it before the handler runs, as the platform does. */
  function storedAlarm() {
    let at: number | null = null
    const ctx: DurableObjectAlarmContext = {
      setAlarm: async (time) => { at = Number(time) },
      getAlarm: async () => at,
    }
    return {
      ctx,
      /** How far away the pending alarm is, or null for none. */
      delay: () => (at === null ? null : at - Date.now()),
      /** Returns the time it fired at. */
      async fire(runner: { alarm(): Promise<void> }) {
        if (at === null) throw new Error('no alarm is pending')
        const firedAt = Math.max(at, Date.now())
        vi.setSystemTime(firedAt)
        at = null
        await runner.alarm()
        return firedAt
      },
    }
  }

  /** Fires alarms until none is pending and returns when each one fired, in ms after START. */
  async function drain(alarm: ReturnType<typeof storedAlarm>, runner: { alarm(): Promise<void> }) {
    const wakes: number[] = []
    while (alarm.delay() !== null) {
      if (wakes.length === 100) throw new Error('the runner does not stop waking')
      wakes.push(await alarm.fire(runner) - START)
    }
    return wakes
  }

  class QueueRunner extends JobRunnerDO {
    /** What maxIdleDelayMs() returns; undefined keeps the default. */
    maxIdle: number | undefined = MINUTE
    constructor(ctx: DurableObjectAlarmContext, protected readonly queue: Queued[], handler: () => Promise<void> = async () => {}) {
      const registry = testHandlers()
      registry.register('a', okSchema(), handler)
      super(ctx, registry.handlers)
    }
    protected async pullNext(): Promise<PulledJob | null> {
      const index = this.queue.findIndex(({ dueAt }) => dueAt <= Date.now())
      return pulled(this.queue.splice(index, index < 0 ? 0 : 1)[0]?.job)
    }
    protected async hasBacklog(): Promise<boolean> {
      return this.queue.length > 0
    }
    protected override maxIdleDelayMs(): number {
      return this.maxIdle ?? super.maxIdleDelayMs()
    }
  }

  const queued = (dueAt: number): Queued => ({ dueAt, job: { type: 'a', payload: { n: 1 } } })

  /** Fires `count` alarms and returns the delay each one re-armed with. */
  async function delays(alarm: ReturnType<typeof storedAlarm>, runner: QueueRunner, count: number) {
    const seen: (number | null)[] = []
    for (let i = 0; i < count; i++) {
      await alarm.fire(runner)
      seen.push(alarm.delay())
    }
    return seen
  }

  it('without it, ticks stay REARM_DELAY_MS apart and nudge() leaves a pending alarm', async () => {
    const alarm = storedAlarm()
    const runner = new QueueRunner(alarm.ctx, [queued(START + HOUR)])
    runner.maxIdle = undefined
    await runner.nudge()
    expect(await delays(alarm, runner, 3)).toEqual([REARM_DELAY_MS, REARM_DELAY_MS, REARM_DELAY_MS])
    await alarm.ctx.setAlarm(Date.now() + 30_000)
    await runner.nudge()
    expect(alarm.delay()).toBe(30_000)
  })

  it.each([
    [MINUTE, [3_000, 6_000, 12_000, 24_000, 48_000, 60_000, 60_000]],
    [10_000, [3_000, 6_000, 10_000, 10_000]],
    [500, [500, 500, 500]],
  ])('doubles the delay on each idle tick in a row, up to the %i ms the runner sets', async (maxIdle, expected) => {
    const alarm = storedAlarm()
    const runner = new QueueRunner(alarm.ctx, [queued(START + 24 * HOUR)])
    runner.maxIdle = maxIdle
    await runner.nudge()
    expect(await delays(alarm, runner, expected.length)).toEqual(expected)
  })

  it('asks for the limit on every tick, so it can follow the jobs that are queued', async () => {
    const alarm = storedAlarm()
    const runner = new QueueRunner(alarm.ctx, [queued(START + HOUR)])
    await runner.nudge()
    await delays(alarm, runner, 5)
    runner.maxIdle = 5_000
    expect(await delays(alarm, runner, 1)).toEqual([5_000])
  })

  it.each([500, 10_000, MINUTE])('starts a job scheduled for later at most %i ms after it is due', async (maxIdle) => {
    const alarm = storedAlarm()
    const dueAt = START + 100_001
    let startedAt = 0
    const runner = new QueueRunner(alarm.ctx, [queued(dueAt)], async () => { startedAt = Date.now() })
    runner.maxIdle = maxIdle
    await runner.nudge()
    while (startedAt === 0) await alarm.fire(runner)
    expect(startedAt).toBeGreaterThanOrEqual(dueAt)
    expect(startedAt - dueAt).toBeLessThanOrEqual(maxIdle)
  })

  it('a limit of a minute turns 2,400 wakes an hour into fewer than 70', async () => {
    const alarm = storedAlarm()
    const runner = new QueueRunner(alarm.ctx, [queued(START + HOUR)])
    await runner.nudge()
    expect((await drain(alarm, runner)).length).toBeLessThan(70)
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('refuses the limit %s', async (maxIdle) => {
    const alarm = storedAlarm()
    const runner = new QueueRunner(alarm.ctx, [queued(START + HOUR)])
    runner.maxIdle = maxIdle
    await runner.nudge()
    await expect(alarm.fire(runner)).rejects.toThrow(RangeError)
  })

  it('a tick that found work goes back to REARM_DELAY_MS', async () => {
    const alarm = storedAlarm()
    const queue = [queued(START + HOUR)]
    const runner = new QueueRunner(alarm.ctx, queue)
    await runner.nudge()
    await delays(alarm, runner, 4)
    queue.push(queued(START))
    expect(await delays(alarm, runner, 2)).toEqual([REARM_DELAY_MS, 3_000])
  })

  it('an empty backlog ends the run of idle ticks', async () => {
    const alarm = storedAlarm()
    const queue = [queued(START + HOUR)]
    const runner = new QueueRunner(alarm.ctx, queue)
    await runner.nudge()
    await delays(alarm, runner, 4)
    queue.length = 0
    expect(await delays(alarm, runner, 1)).toEqual([null])
    queue.push(queued(START + 2 * HOUR))
    await runner.nudge()
    expect(await delays(alarm, runner, 1)).toEqual([3_000])
  })

  it('a handler that throws re-arms at REARM_DELAY_MS', async () => {
    const alarm = storedAlarm()
    const queue = [queued(START + HOUR)]
    const runner = new QueueRunner(alarm.ctx, queue, async () => { throw new Error('transient') })
    await runner.nudge()
    await delays(alarm, runner, 4)
    queue.push(queued(START))
    await expect(alarm.fire(runner)).rejects.toThrow('transient')
    expect(alarm.delay()).toBe(REARM_DELAY_MS)
    expect(await delays(alarm, runner, 1)).toEqual([3_000])
  })

  it('a pullNext that throws re-arms at REARM_DELAY_MS and is not an idle tick', async () => {
    const alarm = storedAlarm()
    let broken = false
    class Flaky extends QueueRunner {
      protected override async pullNext() {
        if (broken) throw new Error('storage unavailable')
        return super.pullNext()
      }
    }
    const runner = new Flaky(alarm.ctx, [queued(START + HOUR)])
    await runner.nudge()
    await delays(alarm, runner, 4)
    broken = true
    await expect(alarm.fire(runner)).rejects.toThrow('storage unavailable')
    expect(alarm.delay()).toBe(REARM_DELAY_MS)
    await expect(alarm.fire(runner)).rejects.toThrow('storage unavailable')
    expect(alarm.delay()).toBe(REARM_DELAY_MS)
    broken = false
    expect(await delays(alarm, runner, 1)).toEqual([3_000])
  })

  it('a runner with its own runNext backs off only when the default one found nothing in the whole tick', async () => {
    const alarm = storedAlarm()
    const queue = [queued(START + HOUR)]
    let calls = 2
    class OwnRunNext extends QueueRunner {
      protected override async runNext() {
        for (let i = 0; i < calls; i++) await super.runNext()
      }
    }
    const runner = new OwnRunNext(alarm.ctx, queue)
    await runner.nudge()
    expect(await delays(alarm, runner, 2)).toEqual([3_000, 6_000])
    queue.push(queued(START)) // found by the first call; the second finds nothing
    expect(await delays(alarm, runner, 1)).toEqual([REARM_DELAY_MS])
    calls = 0 // says nothing about the backlog
    expect(await delays(alarm, runner, 2)).toEqual([REARM_DELAY_MS, REARM_DELAY_MS])
  })

  it('a runner with its own nextDueAt gets the back-off from super', async () => {
    const alarm = storedAlarm()
    class OwnNextDueAt extends QueueRunner {
      protected override async nextDueAt() {
        return super.nextDueAt()
      }
    }
    const runner = new OwnNextDueAt(alarm.ctx, [queued(START + HOUR)])
    await runner.nudge()
    expect(await delays(alarm, runner, 3)).toEqual([3_000, 6_000, 12_000])
  })

  it('nudge() brings a backed-off alarm forward to now, so new work starts at once', async () => {
    const alarm = storedAlarm()
    const queue = [queued(START + HOUR)]
    const handler = vi.fn(async () => {})
    const runner = new QueueRunner(alarm.ctx, queue, handler)
    await runner.nudge()
    await delays(alarm, runner, 6)
    queue.push(queued(START))
    vi.setSystemTime(Date.now() + REARM_DELAY_MS)
    await runner.nudge()
    expect(alarm.delay()).toBe(0)
    await alarm.fire(runner)
    expect(handler).toHaveBeenCalledOnce()
  })

  it.each([1, 6])('nudge() on a fresh instance brings forward an alarm backed off by %i idle ticks', async (ticks) => {
    const alarm = storedAlarm()
    const queue = [queued(START + HOUR)]
    const evicted = new QueueRunner(alarm.ctx, queue)
    await evicted.nudge()
    await delays(alarm, evicted, ticks)
    await new QueueRunner(alarm.ctx, queue).nudge()
    expect(alarm.delay()).toBe(0)
  })

  it('nudge() on every request wakes no more often than a flat REARM_DELAY_MS, and leaves no wakes behind', async () => {
    const alarm = storedAlarm()
    const runner = new QueueRunner(alarm.ctx, [queued(START + HOUR)])
    const wakes: number[] = []
    for (let at = 0; at <= 15_000; at += 100) {
      while ((alarm.delay() ?? Infinity) <= START + at - Date.now()) wakes.push(await alarm.fire(runner) - START)
      vi.setSystemTime(START + at)
      await runner.nudge()
    }
    expect(wakes).toEqual(Array.from({ length: 11 }, (_, tick) => tick * REARM_DELAY_MS))
    // Then only the last nudge() and the back-off are left.
    expect([await alarm.fire(runner) - START, await alarm.fire(runner) - START]).toEqual([16_500, 16_500 + MINUTE])
  })

  it('nudge() during an idle tick is not pushed back by the back-off', async () => {
    const alarm = storedAlarm()
    class NudgedMidTick extends QueueRunner {
      protected override async hasBacklog() {
        await this.nudge()
        return super.hasBacklog()
      }
    }
    const runner = new NudgedMidTick(alarm.ctx, [queued(START + HOUR)])
    await runner.nudge()
    await alarm.fire(runner)
    expect(alarm.delay()).toBe(0)
  })

  it('nudge() leaves an alarm that the back-off cannot have set', async () => {
    const alarm = storedAlarm()
    const runner = new QueueRunner(alarm.ctx, [])
    await runner.nudge(START + MINUTE + 1)
    await runner.nudge()
    expect(alarm.delay()).toBe(MINUTE + 1)
    await runner.nudge(START + REARM_DELAY_MS)
    await runner.nudge()
    expect(alarm.delay()).toBe(REARM_DELAY_MS)
  })

  describe('a wake that nudge() displaced', () => {
    /** Its `hasBacklog()` leaves out work due later, so only the displaced wake can start that work. */
    class ReadyOnlyRunner extends QueueRunner {
      protected override async hasBacklog() {
        return this.queue.some(({ dueAt }) => dueAt <= Date.now())
      }
    }

    /** Queues a job for each time in `dueAt` (ms after START). `duringFirst` runs inside the first handler call. */
    function setup(dueAt: number[], duringFirst?: (runner: ReadyOnlyRunner) => Promise<void>) {
      const alarm = storedAlarm()
      const startedAt: number[] = []
      const runner: ReadyOnlyRunner = new ReadyOnlyRunner(alarm.ctx, dueAt.map((at) => queued(START + at)), async () => {
        startedAt.push(Date.now() - START)
        if (startedAt.length === 1) await duringFirst?.(runner)
      })
      return { alarm, runner, startedAt }
    }

    it('comes back at its time, after the ready work ran', async () => {
      const { alarm, runner, startedAt } = setup([0, 30_000])
      await runner.nudge(START + 30_000)
      await runner.nudge()
      expect(await drain(alarm, runner)).toEqual([0, 30_000])
      expect(startedAt).toEqual([0, 30_000])
    })

    it('comes back once after several nudge() calls, and a drained runner then stops waking', async () => {
      const { alarm, runner } = setup([])
      await runner.nudge(START + 30_000)
      await Promise.all([runner.nudge(), runner.nudge(), runner.nudge()])
      expect(await drain(alarm, runner)).toEqual([0, 30_000])
      await runner.nudge()
      expect(await drain(alarm, runner)).toEqual([30_000])
    })

    it('comes back once when it is displaced again', async () => {
      const { alarm, runner } = setup([])
      await runner.nudge(START + 30_000)
      await runner.nudge()
      await alarm.fire(runner)
      expect(alarm.delay()).toBe(30_000)
      await runner.nudge()
      expect(await drain(alarm, runner)).toEqual([REARM_DELAY_MS, 30_000])
    })

    it.each([[30_000, 20_000], [20_000, 50_000]])('comes back, the earliest first, when two are displaced: %i, then %i during the tick', async (first, second) => {
      const { alarm, runner, startedAt } = setup([0, first, second], async () => {
        await runner.nudge(START + second)
        await runner.nudge()
      })
      await runner.nudge(START + first)
      await runner.nudge()
      const inOrder = [first, second].sort((a, b) => a - b)
      expect(await drain(alarm, runner)).toEqual([0, 0, ...inOrder])
      expect(startedAt).toEqual([0, ...inOrder])
    })

    it('does not replace a later nudge(at) made during the tick', async () => {
      const { alarm, runner, startedAt } = setup([0, 30_000, 50_000], () => runner.nudge(START + 50_000))
      await runner.nudge(START + 30_000)
      await runner.nudge()
      expect(await drain(alarm, runner)).toEqual([0, 30_000, 50_000])
      expect(startedAt).toEqual([0, 30_000, 50_000])
    })

    it('comes back after a nudge() during the tick', async () => {
      const { alarm, runner, startedAt } = setup([0, 30_000], () => runner.nudge())
      await runner.nudge(START + 30_000)
      await runner.nudge()
      expect(await drain(alarm, runner)).toEqual([0, 0, 30_000])
      expect(startedAt).toEqual([0, 30_000])
    })

    it('comes back at once when it passed during the tick', async () => {
      const { alarm, runner, startedAt } = setup([0, 30_000], async () => { vi.setSystemTime(START + 40_000) })
      await runner.nudge(START + 30_000)
      await runner.nudge()
      expect(await drain(alarm, runner)).toEqual([0, 40_000])
      expect(startedAt).toEqual([0, 40_000])
    })

    it('survives a handler that throws', async () => {
      const { alarm, runner, startedAt } = setup([0, 30_000], async () => { throw new Error('transient') })
      await runner.nudge(START + 30_000)
      await runner.nudge()
      await expect(alarm.fire(runner)).rejects.toThrow('transient')
      expect(await drain(alarm, runner)).toEqual([30_000])
      expect(startedAt).toEqual([0, 30_000])
    })

    it('survives a hasBacklog() that throws', async () => {
      const alarm = storedAlarm()
      let broken = true
      class Flaky extends ReadyOnlyRunner {
        protected override async hasBacklog() {
          if (broken) throw new Error('storage unavailable')
          return super.hasBacklog()
        }
      }
      const runner = new Flaky(alarm.ctx, [queued(START), queued(START + 30_000)])
      await runner.nudge(START + 30_000)
      await runner.nudge()
      await expect(alarm.fire(runner)).rejects.toThrow('storage unavailable')
      broken = false
      expect(await drain(alarm, runner)).toEqual([30_000])
    })

    it('comes back after earlier re-arms, once the ready work is drained', async () => {
      const { alarm, runner, startedAt } = setup([0, 0, 0, 30_000])
      await runner.nudge(START + 30_000)
      await runner.nudge()
      expect(await drain(alarm, runner)).toEqual([0, REARM_DELAY_MS, 2 * REARM_DELAY_MS, 30_000])
      expect(startedAt).toEqual([0, REARM_DELAY_MS, 2 * REARM_DELAY_MS, 30_000])
    })

    it('is not kept when nudge(at) displaced it', async () => {
      const { alarm, runner } = setup([])
      await runner.nudge(START + 30_000)
      await runner.nudge(START + 20_000)
      expect(await drain(alarm, runner)).toEqual([20_000])
    })

    it('comes before a later back-off re-arm', async () => {
      const alarm = storedAlarm()
      const runner = new QueueRunner(alarm.ctx, [queued(START + 30_000)])
      await runner.nudge(START + 30_000)
      await runner.nudge()
      expect(await drain(alarm, runner)).toEqual([0, 3_000, 9_000, 21_000, 30_000])
    })

    it('is forgotten by an eviction before the tick, so then only a hasBacklog() that counts later work starts it', async () => {
      const alarm = storedAlarm()
      const dueAt = START + 30_000
      const queue = [queued(dueAt)]
      let startedAt = 0
      const evicted = new QueueRunner(alarm.ctx, queue)
      await evicted.nudge(dueAt)
      await evicted.nudge()
      await drain(alarm, new QueueRunner(alarm.ctx, queue, async () => { startedAt = Date.now() }))
      expect(startedAt).toBeGreaterThanOrEqual(dueAt)
      expect(startedAt - dueAt).toBeLessThanOrEqual(MINUTE)
    })
  })
})
