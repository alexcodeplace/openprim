import { PromoValidationError } from './errors.js'
import { anyLineMatchesScope } from './scope.js'
import { assertPositiveInt, type DiscountableCart, type Promo, type PromoBuyer, type PromoUsage, type PromoValidation } from './types.js'

export function assertPromoShape(promo: Omit<Promo, 'id' | 'vendorId' | 'funder'>): void {
  const hasMoneyField =
    promo.valueAmount !== undefined ||
    promo.minOrderAmount !== undefined ||
    promo.maxDiscountAmount !== undefined ||
    promo.maxOrderAmount !== undefined
  if (hasMoneyField && promo.currency === undefined) {
    throw new PromoValidationError('currency')
  }

  if (promo.maxOrderAmount !== undefined) {
    if (promo.maxOrderAmount <= 0n) {
      throw new PromoValidationError('maxOrderAmount')
    }
    if (
      promo.minOrderAmount !== undefined &&
      promo.maxOrderAmount <= promo.minOrderAmount
    ) {
      throw new PromoValidationError('maxOrderAmount')
    }
  }

  switch (promo.kind) {
    case 'percentage': {
      if (promo.valueBps === undefined) {
        throw new PromoValidationError('valueBps')
      }
      if (promo.valueBps <= 0 || promo.valueBps > 10000) {
        throw new PromoValidationError('valueBps')
      }
      if (promo.valueAmount !== undefined) {
        throw new PromoValidationError('valueAmount')
      }
      if (promo.bogo !== undefined) {
        throw new PromoValidationError('bogo')
      }
      if (promo.maxDiscountAmount !== undefined && promo.maxDiscountAmount <= 0n) {
        throw new PromoValidationError('maxDiscountAmount')
      }
      break
    }
    case 'fixed': {
      if (promo.valueAmount === undefined) {
        throw new PromoValidationError('valueAmount')
      }
      if (promo.valueAmount <= 0n) {
        throw new PromoValidationError('valueAmount')
      }
      if (promo.valueBps !== undefined) {
        throw new PromoValidationError('valueBps')
      }
      if (promo.bogo !== undefined) {
        throw new PromoValidationError('bogo')
      }
      if (promo.maxDiscountAmount !== undefined) {
        throw new PromoValidationError('maxDiscountAmount')
      }
      break
    }
    case 'bogo': {
      if (promo.bogo === undefined) {
        throw new PromoValidationError('bogo')
      }
      if (promo.bogo.buyQty === undefined || promo.bogo.getQty === undefined) {
        throw new PromoValidationError('bogo')
      }
      assertPositiveInt(promo.bogo.buyQty, 'bogo.buyQty')
      assertPositiveInt(promo.bogo.getQty, 'bogo.getQty')
      if (promo.valueBps !== undefined) {
        throw new PromoValidationError('valueBps')
      }
      if (promo.valueAmount !== undefined) {
        throw new PromoValidationError('valueAmount')
      }
      if (promo.maxDiscountAmount !== undefined) {
        throw new PromoValidationError('maxDiscountAmount')
      }
      break
    }
  }
}

/**
 * Whether a promotion fits this cart and buyer. It reads nothing: `checkPromo` is for promotions in the database, and this is for your
 * own. When it has a limit and you don't say how often it was used, this throws, because nobody would notice otherwise.
 */
export function validatePromo(promo: Promo, cart: DiscountableCart, buyer: PromoBuyer & PromoUsage): PromoValidation {
  assertPromoShape(promo)
  const { now = new Date(), uses, usesByBuyer } = buyer
  if (promo.maxUses !== undefined && uses === undefined) throw new PromoValidationError('uses')
  if (promo.perUserCap !== undefined && buyer.userId !== null && usesByBuyer === undefined) throw new PromoValidationError('usesByBuyer')

  if (!promo.active) return { ok: false, reason: 'inactive' }
  if (promo.startsAt !== undefined && now < promo.startsAt) return { ok: false, reason: 'not_started' }
  if (promo.endsAt !== undefined && now >= promo.endsAt) return { ok: false, reason: 'expired' }
  if (promo.currency !== undefined && promo.currency !== cart.currency) return { ok: false, reason: 'currency_mismatch' }

  const subtotal = cart.lines.reduce((sum, line) => sum + line.unitPrice * BigInt(line.qty), 0n)
  if (promo.minOrderAmount !== undefined && subtotal < promo.minOrderAmount) return { ok: false, reason: 'min_order_not_met' }
  if (promo.maxOrderAmount !== undefined && subtotal > promo.maxOrderAmount) return { ok: false, reason: 'max_order_exceeded' }
  if (!anyLineMatchesScope(cart.lines, promo.scope)) return { ok: false, reason: 'out_of_scope' }

  const { firstPurchaseOnly, membersOnly, allowlistOnly } = promo.eligibility
  if (buyer.userId === null && (firstPurchaseOnly || membersOnly || allowlistOnly || promo.perUserCap !== undefined)) return { ok: false, reason: 'authentication_required' }
  if (firstPurchaseOnly && !buyer.isFirstPurchase) return { ok: false, reason: 'not_first_purchase' }
  if (membersOnly && !buyer.isMember) return { ok: false, reason: 'not_member' }
  if (allowlistOnly && !buyer.isAllowlisted) return { ok: false, reason: 'not_on_allowlist' }

  if (promo.maxUses !== undefined && uses! >= promo.maxUses) return { ok: false, reason: 'quota_exhausted' }
  if (promo.perUserCap !== undefined && usesByBuyer! >= promo.perUserCap) return { ok: false, reason: 'per_user_cap_reached' }
  return { ok: true, promo }
}
