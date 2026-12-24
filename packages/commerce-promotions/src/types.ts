import { PromoValidationError } from './errors.js'

export type PromoKind = 'percentage' | 'fixed' | 'bogo'
export type PromoFunder = 'platform' | 'vendor'
export type PromoScope =
  | { kind: 'all' }
  | { kind: 'products'; ids: string[] }
  | { kind: 'categories'; ids: string[] }
  | { kind: 'tags'; tags: string[] }
  | { kind: 'vendor'; vendorId: string }

export interface PromoEligibility {
  firstPurchaseOnly?: boolean
  membersOnly?: boolean
  allowlistOnly?: boolean
}

export interface Promo {
  id: string
  code: string
  kind: PromoKind
  /** For `percentage`: `10`, or `'12.5'`, with at most two decimals. What you read back is a number. */
  percent?: number | string
  valueAmount?: bigint
  currency?: string
  /** Percentage promos only: maximum discount granted, in minor units. */
  maxDiscountAmount?: bigint
  bogo?: { buyQty: number; getQty: number }
  scope: PromoScope
  eligibility: PromoEligibility
  funder: PromoFunder
  maxUses?: number
  perUserCap?: number
  startsAt?: Date
  endsAt?: Date
  minOrderAmount?: bigint
  /** Maximum eligible cart subtotal, in minor units; twin of minOrderAmount. */
  maxOrderAmount?: bigint
  active: boolean
  vendorId: string | null
}

/** Who wants to use a promotion. */
export interface PromoBuyer {
  /** Null for a guest. A promotion with a limit per buyer, or for some buyers only, needs a user. */
  userId: string | null
  /** For `firstPurchaseOnly`. Only your orders know it. */
  isFirstPurchase?: boolean
  /** For `membersOnly`. */
  isMember?: boolean
}

/** For promotions that you keep yourself. `checkPromo` reads these numbers from the database. */
export interface PromoUsage {
  /** How often everybody has used it. Needed for `maxUses`. */
  uses?: number
  /** How often this buyer has used it. Needed for `perUserCap`. */
  usesByBuyer?: number
  /** For `allowlistOnly`. */
  isAllowlisted?: boolean
  /** Now, unless you say otherwise. */
  now?: Date
}

export interface DiscountLine {
  lineId: string
  unitPrice: bigint
  qty: number
  vendorId: string | null
  productId?: string
  categoryIds?: string[]
  tags?: string[]
}

export interface DiscountableCart {
  currency: string
  lines: DiscountLine[]
}

export type PromoRejectReason =
  | 'not_found'
  | 'inactive'
  | 'not_started'
  | 'expired'
  | 'min_order_not_met'
  | 'max_order_exceeded'
  | 'currency_mismatch'
  | 'out_of_scope'
  | 'not_first_purchase'
  | 'not_member'
  | 'not_on_allowlist'
  | 'quota_exhausted'
  | 'per_user_cap_reached'
  | 'authentication_required'
  | 'no_discount'

export type PromoValidation = { ok: true; promo: Promo } | { ok: false; reason: PromoRejectReason }

export interface DiscountResult {
  total: bigint
  perLine: Array<{ lineId: string; amount: bigint }>
  funder: PromoFunder
}

/** The code that a buyer typed, and what it is for. `vendorId` is for a code of one vendor. */
export interface CheckPromoInput extends PromoBuyer {
  code: string
  vendorId?: string | null
  cart: DiscountableCart
  /** A checkout of the same buyer that ends when they use the code again. Its use doesn't count. */
  checkoutId?: string
}

/** `checkoutId` is your order or your checkout. It uses a promotion once. */
export interface RedeemPromoInput extends CheckPromoInput { checkoutId: string }

export type PromoOffer = { ok: true; promoId: string; discount: DiscountResult } | { ok: false; reason: PromoRejectReason }
export type PromoRedemption = { ok: true; promoId: string; redemptionId: string; discount: DiscountResult } | { ok: false; reason: PromoRejectReason }

/** Whose promotions they are: `null` for the shop, or one vendor. Your server decides that, not the browser. */
export interface PromotionOwner { vendorId: string | null }
export interface PromotionTarget extends PromotionOwner { promoId: string }
export type PromotionDefinition = Omit<Promo, 'id' | 'vendorId' | 'funder'>
export interface CreatePromotionInput {
  /** Repeat the call with the same one, and you get the same promotion. */
  operationId: string
  definition: PromotionDefinition
  /** The buyers it is for, with `allowlistOnly`. */
  recipientUserIds?: readonly string[]
}
export type ReplacePromotionInput = Omit<CreatePromotionInput, 'operationId'>
export interface ManagedPromotion { promotion: Promo; recipientUserIds: string[]; uses: number; sealedAt: Date | null }

export function assertPositiveInt(n: number, field: string): void {
  if (!Number.isInteger(n) || n <= 0) {
    throw new PromoValidationError(field)
  }
}
