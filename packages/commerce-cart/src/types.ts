export interface PriceSnapshot {
  amount: bigint
  currency: string
  priceMode: 'inclusive' | 'exclusive'
}

export interface CartLine {
  lineId: string
  variantId: string
  qty: number
  price: PriceSnapshot
  vendorId: string | null
}

export interface Cart {
  id: string
  currency: string
  lines: CartLine[]
  subtotal: bigint
}

/** A cart has one line for each variant, so the variant says which line it is. */
export type CartAction =
  | {
      type: 'addLine'
      variantId: string
      qty: number
      price: PriceSnapshot
      vendorId?: string | null
    }
  | { type: 'setQty'; variantId: string; qty: number }
  | { type: 'removeLine'; variantId: string }
  | { type: 'clear' }

/** What a browser asks for. Your server adds the price and the seller from your catalog, and that is a `CartAction`. */
export type CartRequest =
  | { type: 'addLine'; variantId: string; qty: number }
  | Exclude<CartAction, { type: 'addLine' }>
