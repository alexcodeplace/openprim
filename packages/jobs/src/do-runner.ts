import type { JobEnvelope, JobRegistry, ManyJobsOpts } from './index.js'

/** Minimal `DurableObjectState` alarm surface used by the runner. */
export type DurableObjectAlarmContext = {
  setAlarm(scheduledTime: number | Date): Promise<void>
  getAlarm(): Promise<number | null>
}

/** The delay before the next tick while backlog remains. A back-off set with `maxIdleDelayMs()` starts from it. */
export const REARM_DELAY_MS = 1500

/**
 * The options last as long as the runner, so a text as the key would be the same for every job, and only the first would run.
 * A job here has no ID to add to it. Running one twice is what handlers are ready for, and leaving one out is not.
 */
function forEveryJob<E>(opts: ManyJobsOpts<E> | undefined): ManyJobsOpts<E> | undefined {
  // The types allow only a function, and plain JavaScript can still pass a text.
  if (!opts?.idempotency || typeof opts.idempotency.key === 'function') return opts
  console.warn('JobRunnerDO does not use an idempotency key that is the same for every job. Pass a function of the job.')
  const { idempotency: _sameForAll, ...rest } = opts
  return rest
}

/**
 * Alarm-driven job runner. `nudge()` ensures an alarm is pending. `alarm()` drains one unit per tick and re-arms in
 * `finally` using `nextDueAt()`. By default this is `REARM_DELAY_MS` from now while backlog remains. Subclasses can
 * return the earliest due time to wake exactly then, or null when no follow-up alarm is needed. One that cannot read a due
 * time can set `maxIdleDelayMs()` to wake less often while nothing is ready.
 */
export abstract class JobRunnerDO<E> {
  #alarmUpdates = Promise.resolve()
  /** Ticks in a row that found nothing. In memory only, so eviction restarts the back-off. */
  #idleTicks = 0
  /** Whether `pullNext()` found work in this tick; undefined until it has answered. */
  #foundWork: boolean | undefined
  /**
   * Times of the alarms that a no-argument `nudge()`, or arming one of these times again, displaced. `alarm()` arms the
   * earliest again until it has passed. In memory only: an eviction while an earlier alarm is pending falls back to
   * `hasBacklog()`.
   */
  readonly #displaced = new Set<number>()
  /** The last re-arm from `nextDueAt()`. It is not remembered when displaced: the next tick asks `nextDueAt()` again. */
  #ownAlarm: number | undefined
  /** When the last tick ended. In memory only, so the first `nudge()` after an eviction is not held back. */
  #lastTickAt = -Infinity

  protected readonly dispatchOpts?: ManyJobsOpts<E>

  constructor(
    protected readonly ctx: DurableObjectAlarmContext,
    protected readonly registry: JobRegistry<E>,
    protected readonly env: E,
    dispatchOpts?: ManyJobsOpts<E>,
  ) {
    this.dispatchOpts = forEveryJob(dispatchOpts)
  }

  /**
   * With no argument, ensure an alarm is pending. With `at`, ensure it is pending by that time.
   * Use `nudge(Date.now())` to advance a future alarm when newly queued work is ready immediately.
   *
   * When `maxIdleDelayMs()` is above `REARM_DELAY_MS`, no argument also brings a backed-off alarm forward to now, or to
   * `REARM_DELAY_MS` after the last tick when that is later, so frequent calls wake no more often than a flat re-arm. The
   * stored alarm does not say who set it, so any alarm more than `REARM_DELAY_MS` and at most `maxIdleDelayMs()` away
   * counts as backed off, one from `nudge(at)` included. Unless this instance re-armed it itself, the tick then arms
   * the displaced time again, also when `hasBacklog()` is false, which costs at most one extra wake. That time is held in
   * memory: an eviction while an earlier alarm is pending falls back to `hasBacklog()`.
   */
  async nudge(at?: number | Date): Promise<void> {
    const target = typeof at === 'number' ? at : at?.getTime()
    return this.#scheduleAlarm(target)
  }

  #scheduleAlarm(target?: number, keepDisplaced = target === undefined): Promise<void> {
    const update = this.#alarmUpdates.then(async () => {
      const pending = await this.ctx.getAlarm()
      let soonest = Date.now()
      if (pending != null) {
        if (target === undefined ? !this.#isBackedOff(pending) : pending <= target) return
        if (keepDisplaced && pending !== this.#ownAlarm) this.#displaced.add(pending)
        soonest = Math.max(soonest, this.#lastTickAt + REARM_DELAY_MS)
      }
      await this.ctx.setAlarm(target ?? soonest)
    })
    // The caller receives any failure. Later updates still run.
    this.#alarmUpdates = update.catch(() => undefined)
    return update
  }

  #maxIdleDelay(): number {
    const ms = this.maxIdleDelayMs()
    if (!Number.isFinite(ms) || ms <= 0) throw new RangeError('maxIdleDelayMs() must return a positive finite number')
    return ms
  }

  /** Judged from the stored time alone, so it also holds on a new instance after eviction. */
  #isBackedOff(pending: number): boolean {
    const wait = pending - Date.now()
    return wait > REARM_DELAY_MS && wait <= this.#maxIdleDelay()
  }

  /** The next unit of work that is ready, or null when none is. */
  protected abstract pullNext(): Promise<JobEnvelope | null>
  /** Whether any work remains, work due later included: the default `nextDueAt()` stops waking once this is false. */
  protected abstract hasBacklog(): Promise<boolean>

  /**
   * The longest wait between ticks while backlog remains and nothing is ready, in ms. The default is `REARM_DELAY_MS`, a
   * flat tick. A higher value makes the wait double from `REARM_DELAY_MS` up to it with each tick in a row that found
   * nothing; a lower one makes every tick that short.
   *
   * It is also how late a job scheduled for later can start with the default `nextDueAt()`, so choose it for the most
   * punctual job of the runner: a minute can suit jobs scheduled to the minute, not jobs scheduled to the second. It is
   * asked on every tick, so it may depend on what is queued.
   */
  protected maxIdleDelayMs(): number {
    return REARM_DELAY_MS
  }

  /**
   * When the next alarm is due (epoch ms), or null for none. Default, while any backlog remains: `REARM_DELAY_MS` from
   * now, or the back-off that `maxIdleDelayMs()` allows. Override it with the earliest due time to be exact and to wake
   * only then.
   */
  protected async nextDueAt(): Promise<number | null> {
    if (!(await this.hasBacklog())) {
      this.#idleTicks = 0
      return null
    }
    return Date.now() + Math.min(REARM_DELAY_MS * 2 ** this.#idleTicks, this.#maxIdleDelay())
  }

  /**
   * Execute one unit of work. Override when the worker manages its own claim and result; without a call to this one, a tick
   * never counts as idle.
   */
  protected async runNext(): Promise<void> {
    const work = await this.pullNext()
    this.#foundWork ||= Boolean(work)
    if (work) {
      await this.registry.dispatch(this.env, work, this.dispatchOpts)
    }
  }

  async alarm(): Promise<void> {
    // Only what has passed before the tick: work due while it runs still needs its wake.
    for (const at of this.#displaced) if (at <= Date.now()) this.#displaced.delete(at)
    this.#foundWork = undefined
    let idle = false
    try {
      await this.runNext()
      idle = this.#foundWork === false
    } finally {
      this.#idleTicks = idle ? this.#idleTicks + 1 : 0
      this.#lastTickAt = Date.now()
      // Before nextDueAt(), which may throw. An alarm set during this tick is displaced in turn.
      if (this.#displaced.size > 0) await this.#scheduleAlarm(Math.min(...this.#displaced), true)
      const next = await this.nextDueAt()
      if (next != null) {
        this.#ownAlarm = Math.max(next, Date.now())
        await this.#scheduleAlarm(this.#ownAlarm)
      }
    }
  }
}
