import { isD1Client } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import { on, visitsCounts, visitsDays, type VisitKind, type VisitsDb } from './schema.js'

/** Views that are written together. All of them are from one day. */
export interface VisitSum {
  views: number
  visits: number
  /** By kind and name. */
  readonly details: Map<string, { readonly kind: VisitKind; readonly name: string; amount: number }>
}

/** So many rows of details of a day are all written. D1 bills written rows, so of what comes after them it gets only a part. */
export const DETAILS_IN_FULL = 10_000
const LARGEST_WEIGHT = 16
/** D1 takes 100 values in one query, and a row has 4. */
const ROWS_IN_A_QUERY = 24

/** For how many a written row stands, when the day has asked for so many rows before it. */
const weightAfter = (rows: number) => Math.min(LARGEST_WEIGHT, 2 ** Math.floor(rows / DETAILS_IN_FULL))

/** Keeps one of `weight` and counts it that many times, so that the numbers stay right on average. */
function sampled(amount: number, weight: number): number {
  const share = amount / weight
  return (Math.floor(share) + (Math.random() < share % 1 ? 1 : 0)) * weight
}

/** Adds a sum to its day. The totals come first, because they are the ones that have to be right. */
export async function writeSum(db: VisitsDb, day: string, { views, visits, details }: VisitSum): Promise<void> {
  const q = on(db)
  const [total] = await q.insert(visitsDays).values({ day, views, visits, details: details.size }).onConflictDoUpdate({
    target: visitsDays.day,
    set: {
      views: sql`${visitsDays.views} + excluded.views`,
      visits: sql`${visitsDays.visits} + excluded.visits`,
      details: sql`${visitsDays.details} + excluded.details`,
    },
  }).returning({ details: visitsDays.details })
  const before = total!.details - details.size

  // In one order, so that two servers never wait for each other's rows.
  const rows = [...details].sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, { kind, name, amount }], index) => ({ kind, day, name, amount: isD1Client(db) ? sampled(amount, weightAfter(before + index)) : amount }))
    .filter(({ amount }) => amount > 0)
  for (let start = 0; start < rows.length; start += ROWS_IN_A_QUERY) {
    await q.insert(visitsCounts).values(rows.slice(start, start + ROWS_IN_A_QUERY)).onConflictDoUpdate({
      target: [visitsCounts.kind, visitsCounts.day, visitsCounts.name],
      set: { amount: sql`${visitsCounts.amount} + excluded.amount` },
    })
  }
}
