import { isD1Client } from '@openprim/db/locking'
import { and, asc, desc, eq, gte, inArray, lt, lte, or, sql } from 'drizzle-orm'
import { dayIn, daysBefore, isDay } from './day.js'
import { VisitsValidationError } from './errors.js'
import { on, visitsCounts, visitsDays, type VisitKind, type VisitsDb } from './schema.js'
import { DETAILS_IN_FULL } from './write.js'

const MAX_DAYS = 400
const MAX_TOP = 100

export interface ReadVisitsOptions {
  /** How many days, with today. From 1 to 400. */
  days: number
  /** The same as for the counter. */
  timeZone: string
  /** How long the three lists are. 10 unless you say otherwise, and at most 100. */
  top?: number
  now?: Date
}

export interface VisitTotals {
  readonly views: number
  readonly visits: number
}

export interface NamedAmount {
  readonly name: string
  readonly amount: number
}

export interface Visits {
  /** Every day of the period, the last one today. Days without any are there too. */
  readonly timeline: readonly (VisitTotals & { readonly day: string })[]
  /** The same number of days before, or null when not all of them were counted. */
  readonly before: VisitTotals | null
  /** The first day that was counted, or null when there is none yet. */
  readonly since: string | null
  readonly pages: readonly NamedAmount[]
  /** Hosts and campaigns. An empty name stands for people who typed the address, or whose browser doesn't say where they were. */
  readonly sources: readonly NamedAmount[]
  /** Searches that found nothing. */
  readonly searches: readonly NamedAmount[]
  /** A day was so busy that the three lists are estimates. The timeline is exact. */
  readonly estimated: boolean
}

function assertWhole(field: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 1 || value > max) throw new VisitsValidationError(field, `has to be a whole number from 1 to ${max}`)
}

/** What was counted. It asks nobody who may see it, so do that before. */
export async function readVisits(db: VisitsDb, { days, timeZone, top = 10, now = new Date() }: ReadVisitsOptions): Promise<Visits> {
  assertWhole('days', days, MAX_DAYS)
  assertWhole('top', top, MAX_TOP)
  if (Number.isNaN(now.getTime())) throw new VisitsValidationError('now', 'has to be a valid date')
  const today = dayIn(timeZone)(now), first = daysBefore(today, days - 1), firstBefore = daysBefore(first, days)
  const q = on(db)

  const amount = sql<number>`sum(${visitsCounts.amount})`.mapWith(Number)
  const listOf = (kind: VisitKind) => q.select({ name: visitsCounts.name, amount }).from(visitsCounts)
    .where(and(eq(visitsCounts.kind, kind), gte(visitsCounts.day, first), lte(visitsCounts.day, today)))
    .groupBy(visitsCounts.name).orderBy(desc(amount), asc(visitsCounts.name)).limit(top)
  const [counted, pages, sources, searches] = await Promise.all([
    // The first day of all is always among them.
    q.select().from(visitsDays).where(and(
      lte(visitsDays.day, today),
      or(gte(visitsDays.day, firstBefore), eq(visitsDays.day, sql`(select min(day) from visits_days)`)),
    )).orderBy(asc(visitsDays.day)),
    listOf('page'), listOf('source'), listOf('search'),
  ])

  const since = counted[0]?.day ?? null
  const byDay = new Map(counted.map((each) => [each.day, each]))
  const before = { views: 0, visits: 0 }
  for (const { day, views, visits } of counted) {
    if (day < firstBefore || day >= first) continue
    before.views += views
    before.visits += visits
  }
  return {
    timeline: Array.from({ length: days }, (_, index) => {
      const day = daysBefore(today, days - 1 - index), { views, visits } = byDay.get(day) ?? { views: 0, visits: 0 }
      return { day, views, visits }
    }),
    before: since !== null && since <= firstBefore ? before : null,
    since,
    pages,
    sources,
    searches,
    estimated: isD1Client(db) && counted.some(({ day, details }) => day >= first && details > DETAILS_IN_FULL),
  }
}

/**
 * Deletes the details before a day, such as `2025-12-24`. The totals of the days stay. Call it now and then, for example once a day. It asks
 * nobody who may do it, so do that before.
 */
export async function forgetVisits(db: VisitsDb, before: string): Promise<void> {
  if (!isDay(before)) throw new VisitsValidationError('before', 'has to be a day such as 2025-12-24')
  // With the kinds, the key of the table finds the rows.
  await on(db).delete(visitsCounts).where(and(inArray(visitsCounts.kind, ['page', 'source', 'search']), lt(visitsCounts.day, before)))
}
