import type { JobEnvelope, JobRegistry, DispatchOpts } from './index.js'

/** Minimal `DurableObjectState` alarm surface used by the runner. */
export type DurableObjectAlarmContext = {
  setAlarm(scheduledTime: number | Date): Promise<void>
  getAlarm(): Promise<number | null>
}

export const REARM_DELAY_MS = 1500

/**
 * Alarm-driven job runner. `nudge()` ensures an alarm is pending. `alarm()` drains one unit per tick and re-arms in
 * `finally` using `nextDueAt()`. By default this is `REARM_DELAY_MS` from now while backlog remains. Subclasses
 * can return the earliest due time to avoid idle polling, or null when no follow-up alarm is needed.
 */
export abstract class JobRunnerDO<E> {
  #alarmUpdates = Promise.resolve()

  constructor(
    protected readonly ctx: DurableObjectAlarmContext,
    protected readonly registry: JobRegistry<E>,
    protected readonly env: E,
    protected readonly dispatchOpts?: DispatchOpts<E>,
  ) {}

  /**
   * With no argument, ensure an alarm is pending. With `at`, ensure it is pending by that time.
   * Use `nudge(Date.now())` to advance a future alarm when newly queued work is ready immediately.
   */
  async nudge(at?: number | Date): Promise<void> {
    const target = typeof at === 'number' ? at : at?.getTime()
    return this.#scheduleAlarm(target)
  }

  #scheduleAlarm(target?: number): Promise<void> {
    const update = this.#alarmUpdates.then(async () => {
      const pending = await this.ctx.getAlarm()
      if (pending != null && (target === undefined || pending <= target)) return
      await this.ctx.setAlarm(target ?? Date.now())
    })
    // The caller receives any failure. Later updates still run.
    this.#alarmUpdates = update.catch(() => undefined)
    return update
  }

  protected abstract pullNext(): Promise<JobEnvelope | null>
  protected abstract hasBacklog(): Promise<boolean>

  /** When the next alarm is due (epoch ms), or null for none. Default: `REARM_DELAY_MS` from now while any backlog remains. */
  protected async nextDueAt(): Promise<number | null> {
    return (await this.hasBacklog()) ? Date.now() + REARM_DELAY_MS : null
  }

  /** Execute one unit of work. Override when the worker manages its own claim and result. */
  protected async runNext(): Promise<void> {
    const work = await this.pullNext()
    if (work) {
      await this.registry.dispatch(this.env, work, this.dispatchOpts)
    }
  }

  async alarm(): Promise<void> {
    try {
      await this.runNext()
    } finally {
      const next = await this.nextDueAt()
      if (next != null) {
        await this.#scheduleAlarm(Math.max(next, Date.now()))
      }
    }
  }
}
