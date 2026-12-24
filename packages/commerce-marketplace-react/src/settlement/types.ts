import type { ReactNode } from 'react'
import type { VendorProfile, VendorEarningPage, VendorPayoutPage, VendorDestinationView,
  VendorListInput, VendorApplicationInput, VendorShippingInput, RequestVendorPayoutInput } from '@openprim/commerce-marketplace/settlement'
import type { VendorBindingError } from './errors.js'

/** What one account of the seller holds. `getAccountBalance` of `@openprim/ledger` answers with the same type. */
export interface VendorBalance {
  account: {
    id: string
    ownerRef: string
    purpose: string
    currency: string
    kind: 'cash' | 'credit'
    status: 'active' | 'frozen'
    createdAt: Date
  }
  pendingMinor: bigint
  maturedMinor: bigint
  carriedDebtMinor: bigint
  withdrawableMinor: bigint
  lifetimeEarnedMinor: bigint
}
export interface VendorWorkspaceRequest { earnings?: VendorListInput; payouts?: VendorListInput }
export interface VendorWorkspace {
  profile: VendorProfile | null
  balances: VendorBalance[]
  earnings: VendorEarningPage
  payouts: VendorPayoutPage
  destinations: VendorDestinationView[]
}
/** The server derives the actor and composes native read APIs after the requested existing operation. */
export interface VendorWorkspaceClient {
  read(input: VendorWorkspaceRequest): Promise<unknown>
  apply(input: VendorApplicationInput): Promise<unknown>
  saveShipping(input: VendorShippingInput): Promise<unknown>
  requestPayout(input: RequestVendorPayoutInput): Promise<unknown>
  cancelPayout(payoutId: string): Promise<unknown>
  mature(currency: string): Promise<unknown>
}
export interface VendorSettlementProviderProps {
  client: VendorWorkspaceClient
  userId: string
  scopeKey: string
  initialData?: VendorWorkspace | null
  children: ReactNode
}
export interface VendorWorkspaceBinding {
  data: VendorWorkspace | null
  /** A call to your server is running. */
  pending: boolean
  /** Nobody knows how the last change ended. Call `reload` before the next one. */
  needsReload: boolean
  error: VendorBindingError | null
  reload(input?: VendorWorkspaceRequest): Promise<VendorWorkspace>
  apply(input: VendorApplicationInput): Promise<VendorWorkspace>
  saveShipping(input: VendorShippingInput): Promise<VendorWorkspace>
  requestPayout(input: RequestVendorPayoutInput): Promise<VendorWorkspace>
  cancelPayout(payoutId: string): Promise<VendorWorkspace>
  mature(currency: string): Promise<VendorWorkspace>
}
