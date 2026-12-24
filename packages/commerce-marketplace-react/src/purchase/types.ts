import type { ReactNode } from 'react'
import type { PreparePurchaseInput, PurchaseView } from '@openprim/commerce-marketplace/purchase'
import type { PurchaseBindingError } from './errors.js'

export type PurchasePaymentAction = { kind: 'redirect'; url: string }
  | { kind: 'client_secret'; provider: string; clientSecret: string }
export interface PurchaseBrowserResponse { purchase: PurchaseView; paymentAction: PurchasePaymentAction | null }
/** The host authenticates every route. No browser method accepts a paid/verified provider verdict. */
export interface PurchaseBrowserClient {
  prepare(input: PreparePurchaseInput): Promise<unknown>
  commit(purchaseId: string): Promise<unknown>
  read(purchaseId: string): Promise<unknown>
  cancel(purchaseId: string): Promise<unknown>
}
export interface PurchaseProviderProps {
  client: PurchaseBrowserClient
  buyerUserId: string
  scopeKey: string
  /** What your server has loaded already. */
  initialData?: PurchaseBrowserResponse | null
  children: ReactNode
}
export interface PurchaseBindingState {
  purchase: PurchaseView | null
  paymentAction: PurchasePaymentAction | null
  /** A call to your server is running. */
  pending: boolean
  /** Nobody knows how the last step ended. Call `reload` before the next one. */
  needsReload: boolean
  error: PurchaseBindingError | null
  canCommit: boolean
  canCancel: boolean
  prepare(input: PreparePurchaseInput): Promise<PurchaseView>
  commit(): Promise<PurchaseView>
  reload(purchaseId?: string): Promise<PurchaseView>
  cancel(): Promise<PurchaseView>
}
