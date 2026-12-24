import { isD1Client } from '@openprim/db/locking'
import { dayIn } from './day.js'
import { VisitsValidationError } from './errors.js'
import type { VisitReport } from './report.js'
import type { VisitKind, VisitsDb } from './schema.js'
import { writeSum, type VisitSum } from './write.js'

/** A Worker may go on for 30 seconds after its answer, and D1 bills written rows. Postgres has no such limits. */
const COLLECT_MS = { d1: 20_000, postgres: 2_000 }
/** After this much longer, whoever had to write a sum is gone. */
const PATIENCE_MS = 10_000
/** Different names in one sum. More than a site has within seconds, unless somebody makes them up. */
const MAX_NAMES = 200
/** What a timer can wait for. */
const MAX_COLLECT_MS = 2 ** 31 - 1

export interface VisitCounterOptions {
  /** Where the site is, such as `Europe/Berlin`. It decides when a day ends. */
  timeZone: string
  /**
   * How long views are added up before they are written: 2 seconds on Postgres and 20 on D1, unless you say otherwise. On Workers, stay at 20
   * seconds or less: they end the work 30 seconds after the answer, so a sum that takes longer would never be written.
   */
  collectMs?: number
  /** Gets the error when a sum could not be written. That sum is lost. `console.error` unless you say otherwise. */
  report?: (error: unknown) => void
}

export interface CountOptions {
  db: VisitsDb
  /**
   * Gets the work that goes on after your answer. On Workers, `(work) => ctx.waitUntil(work)`. On a server of your own, `() => {}`. The
   * work never fails: errors go to `report`.
   */
  waitUntil(work: Promise<void>): void
}

export interface VisitCounter {
  /** Adds one view to the sum in memory. `visitHandler` calls it for you, once it has checked the mark. */
  count(report: Omit<VisitReport, 'key'>, options: CountOptions): void
}

/** The host without "www." and port, or the name of a campaign. Empty for anything else, such as a whole address. */
function sourceName(from: string): string {
  const name = from.trim().toLowerCase().replace(/^www\./, '').replace(/:\d+$/, '')
  return /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,99}$/u.test(name) ? name : ''
}

function add({ details }: VisitSum, kind: VisitKind, name: string): void {
  const key = `${kind} ${name}`, known = details.get(key)
  if (known) known.amount += 1
  else if (details.size < MAX_NAMES) details.set(key, { kind, name, amount: 1 })
}

/**
 * Adds up views in memory and writes them as one sum a moment later. Make one for each site and keep it as long as the process: a new one for
 * every request would write every view by itself.
 */
export function createVisitCounter({ timeZone, collectMs, report = console.error }: VisitCounterOptions): VisitCounter {
  const dayOf = dayIn(timeZone)
  if (collectMs !== undefined && !(collectMs >= 0 && collectMs <= MAX_COLLECT_MS)) {
    throw new VisitsValidationError('collectMs', `has to be from 0 to ${MAX_COLLECT_MS}`)
  }
  /** What waits to be written, by day. */
  const sums = new Map<string, VisitSum & { writeBy: number }>()

  async function writeLater(db: VisitsDb, day: string, sum: VisitSum, ms: number): Promise<void> {
    await new Promise((resolve) => { setTimeout(resolve, ms) })
    // Somebody else took over because this one was late, and was faster.
    if (sums.get(day) !== sum) return
    sums.delete(day)
    // Not again: when only the answer of the database got lost, the views would count twice. A `report` that fails must not end the process.
    await writeSum(db, day, sum).catch(report).catch(console.error)
  }

  return {
    count({ page, missed, arrived, from }, { db, waitUntil }) {
      const now = Date.now(), today = dayOf(now)
      const sum = sums.get(today) ?? { views: 0, visits: 0, details: new Map(), writeBy: Number.NEGATIVE_INFINITY }
      sums.set(today, sum)
      sum.views += 1
      add(sum, 'page', page)
      if (missed) add(sum, 'search', missed)
      if (arrived) {
        sum.visits += 1
        add(sum, 'source', sourceName(from))
      }

      const ms = collectMs ?? COLLECT_MS[isD1Client(db) ? 'd1' : 'postgres']
      for (const [day, waiting] of sums) {
        // Nobody writes a new sum yet, and a runtime can end a request before it has written.
        if (now < waiting.writeBy + PATIENCE_MS) continue
        waiting.writeBy = now + ms
        waitUntil(writeLater(db, day, waiting, ms))
      }
    },
  }
}
