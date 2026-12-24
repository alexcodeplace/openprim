import { getTransactionIdentity } from '@openprim/db'
import type { CheckoutVendorReader } from '../purchase.js'
import type { MarketplaceSettlementSchema } from './schema.js'
import { profileView, requireConfiguration, vendorById } from './rows.js'
import { safely, SellerSettlementError } from './errors.js'
import * as v from './validate.js'

/** Real vendor/profile rows are the checkout source; the host does not supply an approval verdict. */
export function createMarketplaceVendorReader<S extends MarketplaceSettlementSchema>(): CheckoutVendorReader<S> {
  return { async lockVendors(tx, values) {
    getTransactionIdentity(tx)
    if (!Array.isArray(values) || values.length > 64) throw new SellerSettlementError('SELLER_INVALID_INPUT', 'vendorIds')
    const ids = Array.from(values, value => v.uuid(value, 'vendorId'))
    if (new Set(ids).size !== ids.length) throw new SellerSettlementError('SELLER_INVALID_INPUT', 'vendorIds')
    return safely(async () => {
      const result = []
      for (const id of [...ids].sort()) {
        const row = await vendorById(tx, id, true)
        if (!row) throw new SellerSettlementError('SELLER_NOT_FOUND')
        if (row.status !== 'approved') throw new SellerSettlementError('SELLER_INVALID_STATE')
        const profile = await profileView(tx, row)
        await requireConfiguration(tx, profile)
        result.push({ vendorId: profile.vendorId, ownerUserId: profile.ownerUserId, status: profile.status,
          merchandiseFeeBasisPoints: profile.merchandiseFeeBasisPoints, shippingFeeBasisPoints: profile.shippingFeeBasisPoints!,
          origin: profile.origin!, shippingOriginCountry: profile.origin!.country, services: profile.services,
          settlementPolicyRef: profile.settlementPolicyRef! })
      }
      return result
    })
  } }
}
