import { OrderIntegrityError } from './errors.js'
import { inArray } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { order, orderLine, orderStep, vendorSplit, type OrdersSchema } from './schema.js'
import type {
  BuyerRef,
  StepRecord,
  StoredOrder,
  StoredOrderLine,
  VendorOrder,
  VendorSplit,
} from './types.js'

type OrderRow = typeof order.$inferSelect
type OrderLineRow = typeof orderLine.$inferSelect
type VendorSplitRow = typeof vendorSplit.$inferSelect
type OrderStepRow = typeof orderStep.$inferSelect

export function rowToBuyerRef(row: {
  buyerUserId: string | null
  buyerGuestEmail: string | null
}): BuyerRef {
  if (row.buyerUserId !== null) {
    return { userId: row.buyerUserId }
  }
  return { guestEmail: row.buyerGuestEmail! }
}

export function mapLineRow(line: OrderLineRow): StoredOrderLine {
  return {
    id: line.id,
    orderId: line.orderId,
    variantId: line.variantId,
    kind: line.kind,
    qty: line.qty,
    unitPrice: line.unitPrice,
    lineTotal: line.lineTotal,
    vendorId: line.vendorId ?? null,
    title: line.title,
    paidMinor: line.paidMinor,
    taxMinor: line.taxMinor,
  }
}

function mapSplitRow(split: VendorSplitRow): VendorSplit {
  return {
    id: split.id,
    orderId: split.orderId,
    vendorId: split.vendorId ?? null,
    amount: split.amount,
    funder: split.funder,
  }
}

/** The order step that keeps the status an order had before its refund, unless it was `paid`. It is not a step of the delivery. */
export const BEFORE_REFUND = 'before-refund'

export function stepsFromRows(rows: OrderStepRow[]): Record<string, StepRecord> {
  const steps: Record<string, StepRecord> = {}
  for (const row of rows) {
    if (row.stepId === BEFORE_REFUND) continue
    steps[row.stepId] = row.result as StepRecord
  }
  return steps
}

export function assembleOrder(
  row: OrderRow,
  lines: StoredOrderLine[],
  splits: VendorSplit[],
  steps: Record<string, StepRecord>,
): StoredOrder {
  if (typeof row.shipping !== 'bigint' || row.shipping < 0n) throw new OrderIntegrityError('total')
  return {
    id: row.id,
    buyerRef: rowToBuyerRef(row),
    status: row.status,
    currency: row.currency,
    priceMode: row.priceMode,
    subtotal: row.subtotal,
    shipping: row.shipping,
    tax: row.tax,
    discount: row.discount,
    total: row.total,
    lines,
    splits,
    fulfillmentState: { steps },
    createdAt: row.createdAt,
    paidAt: row.paidAt,
  }
}

/** What buyers and sellers get of a step. Everything else in its result is for your server. */
const STEP_FIELDS = ['kind', 'lineId', 'status', 'carrierName', 'trackingNumber', 'trackingUrl', 'sentAt'] as const

function shownSteps(steps: Record<string, StepRecord>): Record<string, StepRecord> {
  const shown = (result: StepRecord | null) => Object.fromEntries(STEP_FIELDS.flatMap((field) => {
    const value = result?.[field]
    return typeof value === 'string' ? [[field, value]] : []
  }))
  return Object.fromEntries(Object.entries(steps).map(([stepId, result]) => [stepId, shown(result)]))
}

/**
 * What a buyer may see of an order: all of it except how the money is shared out and what your server saved with a step. A buyer who
 * sells on the order sees their own splits.
 */
export function buyerOrder(full: StoredOrder, vendorId?: string): StoredOrder {
  return {
    ...full, splits: full.splits.filter((split) => split.vendorId !== null && split.vendorId === vendorId),
    fulfillmentState: { steps: shownSteps(full.fulfillmentState.steps) },
  }
}

/**
 * What a vendor may see of an order: their own lines, splits and delivery steps, and not who bought it. Amounts are those of their
 * lines, without shipping. Tax and discount are shared out by line value when the lines do not have their own. An order of one vendor
 * alone keeps its amounts.
 */
export function vendorOrder({ buyerRef: _buyer, ...full }: StoredOrder, vendorId: string): VendorOrder {
  const steps = shownSteps(full.fulfillmentState.steps)
  const lines = full.lines.filter((line) => line.vendorId === vendorId)
  const splits = full.splits.filter((split) => split.vendorId === vendorId)
  if (lines.length === full.lines.length) return { ...full, splits, fulfillmentState: { steps } }
  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0n)
  const share = (amount: bigint) => full.subtotal === 0n ? 0n : amount * subtotal / full.subtotal
  const exact = lines.every((line) => line.paidMinor !== null && line.taxMinor !== null)
  const tax = exact ? lines.reduce((sum, line) => sum + (line.taxMinor ?? 0n), 0n) : share(full.tax)
  const total = exact ? lines.reduce((sum, line) => sum + (line.paidMinor ?? 0n), 0n) : share(full.total - full.shipping)
  const reduced = subtotal + (exact || full.priceMode === 'exclusive' ? tax : 0n) - total
  return {
    ...full, lines, splits, subtotal, tax, total, shipping: 0n, discount: reduced > 0n ? reduced : 0n,
    fulfillmentState: {
      steps: Object.fromEntries(Object.entries(steps)
        .filter(([stepId]) => lines.some((line) => stepId.includes(line.id)))),
    },
  }
}

export async function loadOrderChildren<S extends OrdersSchema>(
  q: Querier<S>,
  orderId: string,
): Promise<{
  lines: StoredOrderLine[]
  splits: VendorSplit[]
  steps: Record<string, StepRecord>
}> {
  // A Querier can be one transaction connection; never submit parallel queries to it.
  const lineRows = await q.select().from(orderLine).where(inArray(orderLine.orderId, [orderId]))
  const splitRows = await q.select().from(vendorSplit).where(inArray(vendorSplit.orderId, [orderId]))
  const stepRows = await q.select().from(orderStep).where(inArray(orderStep.orderId, [orderId]))

  return {
    lines: lineRows.map(mapLineRow),
    splits: splitRows.map(mapSplitRow),
    steps: stepsFromRows(stepRows),
  }
}

export async function loadOrdersChildrenBatch(
  q: Querier<OrdersSchema>,
  orderIds: string[],
): Promise<{
  linesByOrderId: Map<string, StoredOrderLine[]>
  splitsByOrderId: Map<string, VendorSplit[]>
  stepsByOrderId: Map<string, Record<string, StepRecord>>
}> {
  if (orderIds.length === 0) {
    return {
      linesByOrderId: new Map(),
      splitsByOrderId: new Map(),
      stepsByOrderId: new Map(),
    }
  }

  // A Querier can be one transaction connection; never submit parallel queries to it.
  const lineRows = await q.select().from(orderLine).where(inArray(orderLine.orderId, orderIds))
  const splitRows = await q.select().from(vendorSplit).where(inArray(vendorSplit.orderId, orderIds))
  const stepRows = await q.select().from(orderStep).where(inArray(orderStep.orderId, orderIds))

  const linesByOrderId = new Map<string, StoredOrderLine[]>()
  for (const line of lineRows) {
    const mapped = mapLineRow(line)
    const bucket = linesByOrderId.get(line.orderId) ?? []
    bucket.push(mapped)
    linesByOrderId.set(line.orderId, bucket)
  }

  const splitsByOrderId = new Map<string, VendorSplit[]>()
  for (const split of splitRows) {
    const mapped = mapSplitRow(split)
    const bucket = splitsByOrderId.get(split.orderId) ?? []
    bucket.push(mapped)
    splitsByOrderId.set(split.orderId, bucket)
  }

  const stepsByOrderId = new Map<string, Record<string, StepRecord>>()
  for (const step of stepRows) {
    if (step.stepId === BEFORE_REFUND) continue
    const bucket = stepsByOrderId.get(step.orderId) ?? {}
    bucket[step.stepId] = step.result as StepRecord
    stepsByOrderId.set(step.orderId, bucket)
  }

  return { linesByOrderId, splitsByOrderId, stepsByOrderId }
}
