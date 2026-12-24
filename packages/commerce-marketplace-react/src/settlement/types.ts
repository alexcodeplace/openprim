import type { ReactNode } from 'react'
import type { AccountBalance } from '@openprim/ledger/accounts'
import type { SellerProfile, SellerEarningPage, SellerPayoutPage, SellerDestinationView,
  SellerListInput, SellerApplicationInput, SellerShippingInput, RequestSellerPayoutInput } from '@openprim/commerce-marketplace/settlement'
import type { SellerBindingError } from './errors.js'

export interface SellerWorkspaceRequest { earnings?: SellerListInput; payouts?: SellerListInput }
export interface SellerWorkspace {
  profile: SellerProfile | null
  balances: AccountBalance[]
  earnings: SellerEarningPage
  payouts: SellerPayoutPage
  destinations: SellerDestinationView[]
}
/** The server derives the actor and composes native read APIs after the requested existing operation. */
export interface SellerWorkspaceClient {
  read(input: SellerWorkspaceRequest): Promise<unknown>
  apply(input: SellerApplicationInput): Promise<unknown>
  saveShipping(input: SellerShippingInput): Promise<unknown>
  requestPayout(input: RequestSellerPayoutInput): Promise<unknown>
  cancelPayout(payoutId: string): Promise<unknown>
  mature(currency: string): Promise<unknown>
}
export interface SellerSettlementProviderProps {
  client: SellerWorkspaceClient
  userId: string
  scopeKey: string
  initialData?: SellerWorkspace | null
  children: ReactNode
}
export interface SellerWorkspaceBinding {
  data: SellerWorkspace | null
  /** A call to your server is running. */
  pending: boolean
  /** Nobody knows how the last change ended. Call `reload` before the next one. */
  needsReload: boolean
  error: SellerBindingError | null
  reload(input?: SellerWorkspaceRequest): Promise<SellerWorkspace>
  apply(input: SellerApplicationInput): Promise<SellerWorkspace>
  saveShipping(input: SellerShippingInput): Promise<SellerWorkspace>
  requestPayout(input: RequestSellerPayoutInput): Promise<SellerWorkspace>
  cancelPayout(payoutId: string): Promise<SellerWorkspace>
  mature(currency: string): Promise<SellerWorkspace>
}
