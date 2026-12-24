/**
 * Checks how the packages work together when listing, pricing, and selling a product.
 *
 * This is NOT a re-test of each module's surface (billing/ledger/tax/uploads/search each have their own
 * tests). It proves the ONE thing a blueprint exists to prove: that the preset's modules COMPOSE into a
 * real flow and the SEAMS BETWEEN THEM hold. The flow is the product lifecycle — list, then sell:
 *
 *   uploads (is this product image real?) + search (index it)
 *     → tax (split the price into net and VAT, before the payment)
 *       → billing.settleCharge (charge once, and book it in the ledger)
 *
 * Two headline properties under test:
 *  1. MONEY: charging the SAME chargeKey twice takes and books the money once.
 *  2. A forged product image is refused BEFORE the product is listed or charged: nothing indexed, nothing in the ledger.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { settleCharge } from '@openprim/billing'
import {
  RejectedImageError,
  validateProductImage,
  type ProductImage,
} from '../src/blueprints/commerce/wiring/uploads'
import { createProductIndex, type ProductIndex } from '../src/blueprints/commerce/wiring/search'
import { resolveInclusiveOrderTax } from '../src/blueprints/commerce/wiring/tax'
import { createPayments, type Payments } from '../src/blueprints/commerce/wiring/payments'
import { createCaptureProvider, type CaptureProvider } from '../src/blueprints/commerce/wiring/billing'

const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const ORDER_DATE = '2026-06-16' // host-resolved YYYY-MM-DD legal date in the country of the shop

type CommerceDeps = {
  index: ProductIndex
  payments: Payments
  payment: CaptureProvider
}

type ListAndSellInput = {
  productId: string
  title: string
  description: string
  image: ProductImage
  chargeKey: string
  /** Inclusive (tax-included) display price, in agorot. */
  grossAgorot: bigint
}

/**
 * The host-owned glue a real app writes (the blueprint NAMES it; here it lives in the test as the
 * composition under proof). ORDER is the property: the upload trust boundary runs BEFORE any catalog
 * or money side effect, and tax resolves the amount BEFORE billing ever sees it (billing imports zero
 * tax).
 */
async function runListAndSell(deps: CommerceDeps, input: ListAndSellInput) {
  // ── LIST ─────────────────────────────────────────────────────────────────
  // 1. UPLOAD TRUST BOUNDARY — sniff the real content-type + size (throws on a spoof/oversize).
  const mime = validateProductImage(input.image, MAX_IMAGE_BYTES)
  // 2. SEARCH — the product becomes findable through the same searchEntities the host federates over.
  deps.index.add({ id: input.productId, title: input.title, description: input.description })

  // ── SELL ─────────────────────────────────────────────────────────────────
  // 3. TAX — net and VAT of the price, before anybody pays.
  const tax = resolveInclusiveOrderTax(input.grossAgorot, ORDER_DATE)
  // 4. BILLING — takes the money and books it, once for each `chargeKey`.
  const { ledger, intentStore } = deps.payments
  const charge = await settleCharge(
    { chargeKey: input.chargeKey, amount: tax.gross, currency: 'ILS', metadata: { productId: input.productId } },
    { provider: deps.payment.provider, ledger, intentStore },
  )

  return { mime, tax, charge }
}

/** PNG 8-byte signature + filler — detectMimeFromMagicBytes returns image/png. */
function pngBytes(): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
}

/** A script-bearing SVG masquerading as an image — magic-bytes rejects dangerous text headers. */
function svgScriptBytes(): Uint8Array {
  return new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  )
}

describe('blueprint: commerce — list+sell composes uploads/search → tax → billing → ledger', () => {
  let deps: CommerceDeps

  beforeEach(async () => {
    deps = { index: createProductIndex(), payments: await createPayments(), payment: createCaptureProvider() }
  })

  function validInput(overrides?: Partial<ListAndSellInput>): ListAndSellInput {
    return {
      productId: 'sku-1',
      title: 'Mechanical Keyboard',
      description: 'Hot-swappable, tactile switches.',
      image: { bytes: pngBytes() },
      chargeKey: 'order-1',
      grossAgorot: 11_800n, // ₪118.00 tax-inclusive (₪100.00 net + 18% VAT)
      ...overrides,
    }
  }

  it('valid product: listed (indexed) → taxed inclusive → charged → booked in the ledger, with an invoice from the provider', async () => {
    const res = await runListAndSell(deps, validInput())
    expect(res.mime).toBe('image/png')

    expect(res.tax.net).toBe(10_000n)
    expect(res.tax.vat).toBe(1_800n)
    expect(res.tax.net + res.tax.vat).toBe(res.tax.gross)

    expect(res.charge).toMatchObject({ kind: 'settled', amount: 11_800n, documentUrls: ['https://invoice.test/order-1.pdf'] })
    expect(deps.payment.charges).toHaveLength(1)
    expect(await deps.payments.booked()).toMatchObject([{ delta: 11_800n }])

    const found = await deps.index.search('keyboard')
    expect(found.groups[0]?.hits[0]?.id).toBe('sku-1')
  })

  it('takes and books the money once when the same charge comes twice', async () => {
    const input = validInput()
    await runListAndSell(deps, input)
    await runListAndSell(deps, input)
    expect(await deps.payments.booked()).toMatchObject([{ delta: 11_800n }])
    expect(deps.payment.charges).toHaveLength(1)
  })

  it('forged product image (script-bearing SVG): rejected at the upload trust boundary → not listed, not charged', async () => {
    await expect(
      runListAndSell(deps, validInput({ image: { bytes: svgScriptBytes() } })),
    ).rejects.toBeInstanceOf(RejectedImageError)

    // fail-closed — the product never reached the catalog or the money path
    const found = await deps.index.search('keyboard')
    expect(found.groups).toHaveLength(0)
    expect(await deps.payments.booked()).toEqual([])
    expect(deps.payment.charges).toHaveLength(0)
  })
})
