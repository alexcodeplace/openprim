import { and, desc, eq, lt, or, type SQL } from 'drizzle-orm'
import { cursorAfter, type Querier, readCursor } from '@openprim/db'
import { ReviewValidationError } from './errors.js'
import { rowToReview } from './row-to-review.js'
import { review, type ReviewsSchema } from './schema.js'
import {
  REVIEW_LIST_DEFAULT_LIMIT,
  REVIEW_LIST_MAX_LIMIT,
  type Page,
  type Review,
} from './types.js'

export interface ListReviewsOptions {
  audience: 'public' | 'admin'
  vendorId?: string
  cursor?: string | null
  limit?: number
}

function resolveLimit(limit: number | undefined): number {
  const raw = limit ?? REVIEW_LIST_DEFAULT_LIMIT
  if (!Number.isFinite(raw) || raw < 1) {
    return REVIEW_LIST_DEFAULT_LIMIT
  }
  return Math.min(Math.floor(raw), REVIEW_LIST_MAX_LIMIT)
}

function buildCursorPredicate(cursor: string): SQL {
  const after = readCursor(cursor)
  if (!after) throw new ReviewValidationError('cursor')
  const { createdAt, id } = after
  return or(
    lt(review.createdAt, createdAt),
    and(eq(review.createdAt, createdAt), lt(review.id, id)),
  )!
}

export async function listReviews(
  q: Querier<ReviewsSchema>,
  productId: string,
  opts: ListReviewsOptions,
): Promise<Page<Review>> {
  const limit = resolveLimit(opts.limit)
  const predicates: SQL[] = [eq(review.productId, productId)]

  if (opts.audience === 'public') {
    predicates.push(eq(review.status, 'approved'))
  }

  if (opts.vendorId !== undefined) {
    predicates.push(eq(review.vendorId, opts.vendorId))
  }

  if (opts.cursor !== undefined && opts.cursor !== null) {
    predicates.push(buildCursorPredicate(opts.cursor))
  }

  const whereClause = and(...predicates)

  const rows = await q
    .select()
    .from(review)
    .where(whereClause)
    .orderBy(desc(review.createdAt), desc(review.id))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const items = pageRows.map(rowToReview)

  const last = pageRows[pageRows.length - 1]
  const nextCursor =
    hasMore && last !== undefined ? cursorAfter(last) : null

  return { items, nextCursor }
}

export interface ListReviewsByVendorOptions {
  audience: 'public' | 'admin'
  productId?: string
  cursor?: string | null
  limit?: number
}

export async function listReviewsByVendor(
  q: Querier<ReviewsSchema>,
  vendorId: string,
  opts: ListReviewsByVendorOptions,
): Promise<Page<Review>> {
  const limit = resolveLimit(opts.limit)
  const predicates: SQL[] = [eq(review.vendorId, vendorId)]

  if (opts.productId !== undefined) {
    predicates.push(eq(review.productId, opts.productId))
  }

  if (opts.audience === 'public') {
    predicates.push(eq(review.status, 'approved'))
  }

  if (opts.cursor !== undefined && opts.cursor !== null) {
    predicates.push(buildCursorPredicate(opts.cursor))
  }

  const whereClause = and(...predicates)

  const rows = await q
    .select()
    .from(review)
    .where(whereClause)
    .orderBy(desc(review.createdAt), desc(review.id))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const items = pageRows.map(rowToReview)

  const last = pageRows[pageRows.length - 1]
  const nextCursor =
    hasMore && last !== undefined ? cursorAfter(last) : null

  return { items, nextCursor }
}
