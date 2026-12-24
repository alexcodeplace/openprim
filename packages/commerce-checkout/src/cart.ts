/** What a checkout reads of a cart. The cart of `@openprim/commerce-cart` fits, and so does one of your own. */
export interface Cart {
  id: string
  currency: string
  lines: CartLine[]
  subtotal: bigint
}

export interface CartLine {
  lineId: string
  variantId: string
  qty: number
  price: PriceSnapshot
  vendorId: string | null
}

export interface PriceSnapshot {
  amount: bigint
  currency: string
  priceMode: 'inclusive' | 'exclusive'
}
