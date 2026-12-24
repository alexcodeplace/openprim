import type { PostgresTransaction } from '@openprim/db'
import { quoteShipping } from '@openprim/commerce-fulfillment/shipping'
import { priceTaxedLines, type TaxPriceLine, type TaxPricingResult } from '@openprim/tax/line-pricing'
import type { OrderFinanceItemInput } from '@openprim/commerce-orders/finance'
import type { NewVendorSplit } from '@openprim/commerce-orders'
import type { DiscountResult } from '@openprim/commerce-promotions'
import type { PurchaseDbSchema } from './schema.js'
import type { CheckoutVendorFacts, PreparePurchaseInput, PurchaseComposition, PurchaseMarket, PurchaseRewardProgram } from './types.js'
import type { CatalogLine } from './catalog.js'
import type { DeliveryRow } from './rows.js'
import { tax as copyTax } from './config.js'
import { deliveryItemId } from './keys.js'
import { PurchaseError, integrity } from './errors.js'
import * as v from './validate.js'

export type DeliveryInput = Omit<DeliveryRow, 'purchaseId' | 'shipmentId'>
export interface QuotedPurchase {
  pricing: TaxPricingResult
  deliveries: DeliveryInput[]
  items: Omit<OrderFinanceItemInput, 'orderLineId'>[]
  budgets: { programKey: string; variantId: string; amountMinor: bigint }[]
  splits: NewVendorSplit[]
}
/** Combines owner-produced discounts, shipping and tax; no alternate rounding or promotion engine. */
export async function quote<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, deps: PurchaseComposition<S>, request: PreparePurchaseInput,
  market: PurchaseMarket, lines: CatalogLine[], sellers: CheckoutVendorFacts[], programs: PurchaseRewardProgram[], discount: DiscountResult | null): Promise<QuotedPurchase> {
  const discounts = new Map((discount?.perLine ?? []).map(item => [item.lineId, item.amount]))
  integrity([...discounts.keys()].every(id => lines.some(line => line.variantId === id)))
  const deliveries: DeliveryInput[] = []
  for (const [position, selected] of request.deliveries.entries()) {
    const seller = sellers.find(seller => seller.vendorId === selected.vendorId)!
    const service = seller.services.find(item => item.id === selected.serviceId)
    if (!service || service.priceMode !== market.priceMode) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'service')
    const address = service.method === 'pickup' ? seller.origin : request.address
    if (!address || (service.method === 'delivery' && address.country !== request.destinationCountry)) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'address')
    const qualifyingSubtotalMinor = lines.filter(line => line.vendorId === seller.vendorId)
      .reduce((sum, line) => sum + line.unitAmountMinor * BigInt(line.quantity) - (discounts.get(line.variantId) ?? 0n), 0n)
    const quoted = quoteShipping({ currency: market.currency, groups: [{ id: seller.vendorId, vendorId: seller.vendorId,
      qualifyingSubtotalMinor, selectedServiceId: service.id, destinationCountry: address.country, services: seller.services }] })
    const charged = quoted.lines[0]
    integrity(charged !== undefined && charged.vendorId === seller.vendorId && charged.currency === market.currency)
    deliveries.push({ vendorId: seller.vendorId, position, serviceId: service.id, method: service.method, address: v.address(address),
      origin: v.address(seller.origin), serviceAmountMinor: service.amountMinor, freeThresholdMinor: service.freeThresholdMinor,
      selectedAmountMinor: charged.amountMinor, qualifyingSubtotalMinor, priceMode: service.priceMode,
      countries: [...service.countries], feeBasisPoints: seller.shippingFeeBasisPoints, pickupLocationId: service.pickupLocationId ?? null })
  }
  const pricedInput: TaxPriceLine[] = [], collectors = new Map<string, 'platform' | 'vendor'>()
  for (const line of lines) {
    const delivery = deliveries.find(item => item.vendorId === line.vendorId)!
    const discountMinor = discounts.get(line.variantId) ?? 0n
    const resolved = copyTax(await deps.tax.resolve(tx, { currency: market.currency, destinationCountry: delivery.address.country,
      vendorCountry: delivery.origin.country, vendorId: line.vendorId, productId: line.productId, kind: 'merchandise',
      unitAmountMinor: line.unitAmountMinor, quantity: line.quantity, priceMode: line.priceMode, discountMinor, discountFunder: discount?.funder ?? null }))
    pricedInput.push({ id: line.variantId, currency: market.currency, unitAmountMinor: line.unitAmountMinor,
      quantity: line.quantity, priceMode: line.priceMode, discountMinor, rate: resolved.rate })
    collectors.set(line.variantId, resolved.collector)
  }
  for (const delivery of deliveries) {
    const id = deliveryItemId(delivery.vendorId)
    const resolved = copyTax(await deps.tax.resolve(tx, { currency: market.currency, destinationCountry: delivery.address.country,
      vendorCountry: delivery.origin.country, vendorId: delivery.vendorId, productId: null, kind: 'shipping',
      unitAmountMinor: delivery.selectedAmountMinor, quantity: 1, priceMode: delivery.priceMode, discountMinor: 0n, discountFunder: null }))
    pricedInput.push({ id, currency: market.currency, unitAmountMinor: delivery.selectedAmountMinor, quantity: 1,
      priceMode: delivery.priceMode, discountMinor: 0n, rate: resolved.rate })
    collectors.set(id, resolved.collector)
  }
  const pricing = priceTaxedLines({ currency: market.currency, lines: pricedInput })
  const items: QuotedPurchase['items'] = [], budgets: QuotedPurchase['budgets'] = []
  const splits = new Map<string | null, bigint>()
  for (const priced of pricing.lines) {
    const line = lines.find(item => item.variantId === priced.id)
    const delivery = line ? undefined : deliveries.find(item => deliveryItemId(item.vendorId) === priced.id)
    integrity(line !== undefined || delivery !== undefined)
    const vendorId = line?.vendorId ?? delivery!.vendorId
    const feeBps = line?.feeBasisPoints ?? delivery!.feeBasisPoints
    const feeBase = line && discount?.funder === 'platform' ? priced.originalNetMinor : priced.netMinor
    const fee = feeBase * BigInt(feeBps) / 10000n
    const platformTaxMinor = collectors.get(priced.id) === 'platform' ? priced.taxMinor : 0n
    const vendorShareMinor = feeBase - fee + priced.taxMinor - platformTaxMinor
    const available = priced.totalMinor - vendorShareMinor - platformTaxMinor
    if (available < 0n) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'discountFunding')
    let rewardBudgetMinor = 0n
    if (line) for (const program of programs) {
      const amountMinor = available * BigInt(program.budgetBasisPoints) / 10000n
      rewardBudgetMinor += amountMinor
      budgets.push({ programKey: program.programKey, variantId: line.variantId, amountMinor })
    }
    integrity(rewardBudgetMinor <= available)
    items.push({ id: priced.id, vendorId, originalNetMinor: priced.originalNetMinor, discountNetMinor: priced.discountNetMinor,
      taxMinor: priced.taxMinor, platformTaxMinor, vendorShareMinor, rewardBudgetMinor, rate: priced.rate })
    splits.set(vendorId, (splits.get(vendorId) ?? 0n) + vendorShareMinor)
    splits.set(null, (splits.get(null) ?? 0n) + priced.totalMinor - vendorShareMinor)
  }
  return { pricing, deliveries, items, budgets, splits: [...splits.entries()].map(([vendorId, amount]) => ({ vendorId, amount, funder: vendorId === null ? 'platform' : 'vendor' })) }
}
