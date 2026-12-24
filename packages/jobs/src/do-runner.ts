import type { Jobs } from './create-jobs.js'
import { codeOf, type JobHandlers } from './handlers.js'
import { runQueued, type JobEnvelope, type QueuedJobsOptions } from './queued.js'

export { defineJobs, JobRejectedError, TerminalJobError } from './handlers.js'
export type { Job, JobHandler, JobHandlers, JobResult, OnJobError } from './handlers.js'
export type { IdempotencyStore, JobEnvelope, QueuedJobsOptions } from './queued.js'

/** Minimal `DurableObjectState` alarm surface used by the runner. */
export type DurableObjectAlarmContext = {
  setAlarm(scheduledTime: number | Date): Promise<void>
  getAlarm(): Promise<number | null>
}

/** The delay before the next tick while backlog remains. A back-off set with `maxIdleDelayMs()` starts from it. */
export const REARM_DELAY_MS = 1500

/** When the database can't be asked for the next job, the runner asks again after this time. */
const ASK_AGAIN_MS = 60_000

/** A job of a queue that you keep yourself. */
export type PulledJob = JobEnvelope & { id: string; attempt?: number }

/**
 * Runs jobs from the alarm of a Durable Object. Give it what `createJobs` returns, and it runs what is due and wakes for the next one:
 * `new JobRunnerDO(ctx.storage, jobs)`. For a queue of your own, give it handlers, and write `pullNext()` and `hasBacklog()`.
 *
 * `nudge()` ensures an alarm is pending. `alarm()` drains one unit per tick and re-arms in
 * `finally` using `nextDueAt()`. By default this is `REARM_DELAY_MS` from now while backlog remains. Subclasses can
 * return the earliest due time to wake exactly then, or null when no follow-up alarm is needed. One that cannot read a due
 * time can set `maxIdleDelayMs()` to wake less often while nothing is ready.
 */
export class JobRunnerDO {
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

  readonly #jobs: Pick<Jobs, 'run' | 'nextDue'> | undefined
  readonly #handlers: JobHandlers

  constructor(
    protected readonly ctx: DurableObjectAlarmContext,
    work: Pick<Jobs, 'run' | 'nextDue'> | JobHandlers,
    protected readonly options?: QueuedJobsOptions,
  ) {
    const jobs = work as Pick<Jobs, 'run' | 'nextDue'>
    this.#jobs = typeof jobs.run === 'function' && typeof jobs.nextDue === 'function' ? jobs : undefined
    this.#handlers = this.#jobs ? {} : work as JobHandlers
  }

  /**
   * Call it after you have added a job. With `createJobs`, the runner then looks at once, or at the time `at`.
   *
   * With a queue of your own, no argument ensures that an alarm is pending, and `at` ensures that it is pending by that time.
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
    if (at === undefined) return this.#scheduleAlarm(this.#jobs ? Date.now() : undefined)
    return this.#scheduleAlarm(Number(at))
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

  /** For a queue of your own: the next job that is ready, or null when none is. */
  protected async pullNext(): Promise<PulledJob | null> {
    return null
  }

  /** For a queue of your own: whether any job remains, also one that is due later. Once this is false, the runner stops waking. */
  protected async hasBacklog(): Promise<boolean> {
    return false
  }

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
   * When the next alarm is due (epoch ms), or null for none. With `createJobs` it is the time of the next job. With a queue of your own,
   * while any backlog remains, it is `REARM_DELAY_MS` from
   * now, or the back-off that `maxIdleDelayMs()` allows. Override it with the earliest due time to be exact and to wake
   * only then.
   */
  protected async nextDueAt(): Promise<number | null> {
    if (this.#jobs) {
      try {
        return (await this.#jobs.nextDue())?.getTime() ?? null
      } catch (error) {
        // An outage must not be the end of the alarm.
        console.error(`the next job could not be read, and is asked for again in a minute: ${codeOf(error)}`)
        return Date.now() + ASK_AGAIN_MS
      }
    }
    if (!(await this.hasBacklog())) {
      this.#idleTicks = 0
      return null
    }
    return Date.now() + Math.min(REARM_DELAY_MS * 2 ** this.#idleTicks, this.#maxIdleDelay())
  }

  /**
   * Runs everything that is due with `createJobs`, or the next job of your own queue. Without a call to this one, a tick never counts as
   * idle.
   */
  protected async runNext(): Promise<void> {
    if (this.#jobs) {
      const { done, failed } = await this.#jobs.run()
      this.#foundWork ||= done + failed > 0
      return
    }
    const work = await this.pullNext()
    this.#foundWork ||= Boolean(work)
    if (!work) return
    const { next, error } = await runQueued(this.#handlers, work.payload, { id: work.id, type: work.type, attempt: work.attempt ?? 1 }, this.options)
    if (next === 'failed') throw error
    if (next === 'again') throw new TypeError(`the job ${work.type} (${work.id}) wants to run again, and only createJobs or Cloudflare Queues can do that`)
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
