import { beforeAll, describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { createOrder } from './create-order.js'
import { isOrderChargeConflictError, isOrderIdempotencyConflictError, isOrderIntegrityError, isOrderValidationError } from './errors.js'
import { markPaid } from './mark-paid.js'
import { pushSchema } from './migrate.js'
import type { OrderInput, OrderInputLine } from './order-input.js'
import { ordersSchema } from './schema.js'

const VARIANT = '11111111-1111-4111-8111-111111111111'
const mug: OrderInputLine = { variantId: VARIANT, kind: 'physical', qty: 2, unitPrice: 1500n }
const input = (over: Partial<OrderInput> = {}): OrderInput => ({
  idempotencyKey: crypto.randomUUID(), buyerRef: { guestEmail: 'ada@example.test' }, currency: 'USD', priceMode: 'exclusive', lines: [mug], total: 3000n, ...over,
})

describe('createOrder with only what the shop knows', () => {
  const db = createPgliteClient({ schema: ordersSchema })
  beforeAll(async () => { await pushSchema(db) }, 60_000)
  const create = (over: Partial<OrderInput> = {}) => db.transaction((tx) => createOrder(tx, input(over)))

  it('works out the sums, and everything is for the platform', async () => {
    expect(await create({ shipping: 500n, total: 3500n })).toMatchObject({
      status: 'pending', subtotal: 3000n, shipping: 500n, tax: 0n, discount: 0n, total: 3500n, paidAt: null,
      lines: [{ unitPrice: 1500n, lineTotal: 3000n }], splits: [{ vendorId: null, amount: 3500n, funder: 'platform' }],
    })
  })

  it('adds up the taxes of the lines and of the shipping', async () => {
    const lines: OrderInputLine[] = [{ variantId: VARIANT, kind: 'physical', qty: 2, lineTotal: 2521n, taxMinor: 479n, paidMinor: 3000n }]
    expect(await create({ lines, shipping: 420n, shippingTaxMinor: 80n, total: 3500n })).toMatchObject({ subtotal: 2521n, tax: 559n })
  })

  it('takes a line total that the pieces do not divide, and keeps it', async () => {
    const lines: OrderInputLine[] = [{ variantId: VARIANT, kind: 'digital', qty: 3, lineTotal: 1000n }]
    expect((await create({ lines, total: 1000n })).lines).toMatchObject([{ qty: 3, unitPrice: 333n, lineTotal: 1000n }])
  })

  it.each<[string, Partial<OrderInput>, string]>([
    ['a total that the lines do not add up to', { total: 2999n }, 'total'],
    ['a price that should have had tax', { total: 3570n }, 'total'],
    ['a given subtotal that is wrong', { subtotal: 2000n }, 'lines'],
    ['a given line total that is wrong', { lines: [{ variantId: VARIANT, kind: 'physical', qty: 2, unitPrice: 1500n, lineTotal: 2999n }], total: 2999n }, 'lines'],
  ])('still refuses %s', async (_name, over, detail) => {
    await expect(create(over)).rejects.toSatisfy((error: unknown) => isOrderIntegrityError(error) && JSON.stringify(error).includes(detail))
  })

  it('asks who gets what as soon as a line is from a seller', async () => {
    const lines = [{ ...mug, vendorId: 'vendor-1' }]
    await expect(create({ lines })).rejects.toSatisfy((error: unknown) => isOrderValidationError(error) && error.field === 'splits')
    expect((await create({ lines, splits: [{ vendorId: 'vendor-1', amount: 3000n, funder: 'vendor' }] })).total).toBe(3000n)
  })

  it('gives the first order to a retry, with or without the sums', async () => {
    const idempotencyKey = crypto.randomUUID()
    const first = await create({ idempotencyKey })
    const spelledOut = {
      idempotencyKey, subtotal: 3000n, tax: 0n, discount: 0n, splits: [{ vendorId: null, amount: 3000n, funder: 'platform' as const }],
      lines: [{ ...mug, unitPrice: 1500n, lineTotal: 3000n, currency: 'USD' }],
    }
    expect((await create({ idempotencyKey })).id).toBe(first.id)
    expect((await create(spelledOut)).id).toBe(first.id)
  })

  describe('for money that is there already', () => {
    it('saves the order as paid, and the payment counts once', async () => {
      const order = await create({ paid: { chargeRef: 'pi_1' } })
      expect(order).toMatchObject({ status: 'paid', paidAt: expect.any(Date) })
      expect(await db.transaction((tx) => markPaid(tx, order.id, 'pi_1'))).toBe(false)
      await expect(db.transaction((tx) => markPaid(tx, order.id, 'pi_2'))).rejects.toMatchObject({ code: 'ORDER_CHARGE_CONFLICT' })
    })

    it('does not take a retry for another payment', async () => {
      const idempotencyKey = crypto.randomUUID()
      const { id } = await create({ idempotencyKey, paid: { chargeRef: 'pi_retry' } })
      expect((await create({ idempotencyKey, paid: { chargeRef: 'pi_retry' } })).id).toBe(id)
      for (const paid of [{ chargeRef: 'pi_another' }, undefined]) {
        await expect(create({ idempotencyKey, paid })).rejects.toSatisfy(isOrderIdempotencyConflictError)
      }
    })

    it('takes a payment for one order only', async () => {
      const paid = { chargeRef: 'pi_once' }
      const { id } = await create({ paid })
      await expect(create({ paid })).rejects.toSatisfy((error: unknown) => isOrderChargeConflictError(error) && error.context.orderId === id)
    })

    it('needs to know which payment', async () => {
      await expect(create({ paid: { chargeRef: '' } })).rejects.toSatisfy(isOrderValidationError)
    })
  })
})
