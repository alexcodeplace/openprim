export interface StockReservationTarget { reservationId: string; holderRef: string }
export interface StockReservation extends StockReservationTarget {
  variantId: string
  qty: number
  expiresAt: Date
  committedAt: Date | null
  consumedAt: Date | null
  releasedAt: Date | null
}
