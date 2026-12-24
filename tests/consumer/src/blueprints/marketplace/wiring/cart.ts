/**
 * A cart with goods of several sellers, and the one purchase that it ends in: the buyer pays once, and each seller sends their own parcel.
 *
 * `prepareMarketplacePurchase` takes the place of `startCheckout` from `@openprim/commerce-checkout`, which is for a shop with one seller. It
 * reads the prices, the stock and the shipping of each seller itself, so it needs only what is in the cart, and how many.
 */
import { applyToCart, cartReduce, groupByVendor, type Cart } from '@openprim/commerce-cart'
import { dbCart, type CartSchema } from '@openprim/commerce-cart/store-db'
import { resolvePrice } from '@openprim/commerce-catalog'
import { getPublicMarketplaceProduct, type MarketplaceCatalogMarket } from '@openprim/commerce-marketplace/catalog'
import { prepareMarketplacePurchase, type MarketplaceDocumentDependencies, type MarketplaceDocumentsSchema } from '@openprim/commerce-marketplace/documents'
import { getBuyerPurchaseByOperation, getPurchase, recordPurchaseOutcome, type PreparePurchaseInput, type PurchaseAttributionFacts, type PurchaseOutcome,
  type PurchaseView } from '@openprim/commerce-marketplace/purchase'
import type { TransactionalDatabase } from '@openprim/db'
import { lock } from '@openprim/db/locking'
import { system, type Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'

export type CartPurchase = Pick<PreparePurchaseInput, 'operationId' | 'market' | 'promotion' | 'credit'> & {
  address: NonNullable<PreparePurchaseInput['address']>
  /** The way of shipping that the buyer chose, for each seller. */
  services: Record<string, string>
}

export function marketplaceCart<S extends MarketplaceDocumentsSchema & CartSchema>(
  db: TransactionalDatabase<S>, documents: MarketplaceDocumentDependencies<S>,
) {
  const carts = dbCart(db)
  return {
    load: ({ userId }: Actor): Promise<Cart | null> => carts.load({ userId }),

    /** The browser says what and how many. The price and the seller come from the catalog. */
    async add({ userId }: Actor, market: MarketplaceCatalogMarket, { productId, variantId, qty }: { productId: string; variantId: string; qty: number }): Promise<Cart> {
      const found = await getPublicMarketplaceProduct(db, { currency: market.currency, priceMode: market.priceMode, productId })
      const variant = found?.product.variants.find(({ id }) => id === variantId)
      if (!found || !variant) throw refusal('INVALID_INPUT', 422, 'variantId')
      return applyToCart(carts, { userId }, { type: 'addLine', variantId, qty, price: resolvePrice(variant, market.currency), vendorId: found.vendor.id })
    },

    /** The buyer goes to pay. The goods are held for them, and the cart stays as it is. The same `operationId` gives the same purchase. */
    async prepare(buyer: Actor, { services, ...chosen }: CartPurchase, attribution: PurchaseAttributionFacts): Promise<PurchaseView> {
      // What was paid has left the cart, so the cart can't say any more what this purchase was.
      const before = await getBuyerPurchaseByOperation(db, buyer, chosen.operationId)
      if (before?.state === 'paid') return before
      const cart = await carts.load({ userId: buyer.userId })
      if (!cart?.lines.length) throw refusal('EMPTY_CART', 409)
      // In a fixed order, so that the same cart is the same request.
      const lines = [...cart.lines].sort((a, b) => (a.variantId < b.variantId ? -1 : 1))
      return db.transaction((tx) => prepareMarketplacePurchase(tx, documents, buyer, {
        ...chosen,
        destinationCountry: chosen.address.country,
        lines: lines.map(({ variantId, qty }) => ({ variantId, qty })),
        deliveries: groupByVendor({ ...cart, lines }).map(({ vendorId }) => ({ vendorId: vendorId ?? '', serviceId: services[vendorId ?? ''] ?? '' })),
      }, attribution))
    },

    /**
     * The money came. What was bought leaves the cart in the same transaction, and what the buyer added while they paid stays. That happens
     * once, also when the provider reports the payment again after the buyer has put the same thing into the cart for another time.
     */
    async recordPaid(purchaseId: string, evidence: Extract<PurchaseOutcome, { kind: 'paid' }>['evidence']): Promise<PurchaseView> {
      return db.transaction(async (tx) => {
        await lock(tx, `purchase-paid:${purchaseId}`)
        const before = await getPurchase(tx, system, purchaseId)
        const purchase = await recordPurchaseOutcome(tx, documents.purchase, purchaseId, { kind: 'paid', evidence })
        if (before?.state !== 'paid') {
          await dbCart(tx).update({ userId: purchase.buyerUserId }, (cart) =>
            purchase.lines.reduce((left, { variantId }) => cartReduce(left, { type: 'removeLine', variantId }), cart))
        }
        return purchase
      })
    },
  }
}
