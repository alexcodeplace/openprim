import type { ReactNode } from 'react'
import type { EnrollAffiliateInput, CreateProgramLinkInput, SetProgramLinkActiveInput,
  ProgramEnrollment, ProgramLinkPage, ProgramLinkCursor } from '@openprim/commerce-marketplace/programs'
import type { ProgramConversionPage, ProgramConversionCursor } from '@openprim/commerce-marketplace/conversions'
import type { ReferralWelcome } from '@openprim/commerce-marketplace/welcome'
import type { ReviewedPayout } from '@openprim/affiliate/payouts'
import type { AccountBalance } from '@openprim/ledger/accounts'
import type { ProgramBindingError } from './errors.js'

export interface ProgramDisplayPolicy {
  programKey: string; kind: 'affiliate' | 'referral'; currency: string
  accountPurpose: string; accountKind: 'cash' | 'credit'; termsVersion: string
}
export interface ProgramWorkspace {
  ownerUserId: string
  programs: ProgramDisplayPolicy[]
  enrollment: ProgramEnrollment | null
  links: ProgramLinkPage
  conversions: ProgramConversionPage
  welcomes: ReferralWelcome[]
  balances: AccountBalance[]
  payouts: ReviewedPayout[]
}
export interface ProgramReadInput { programKey?: string; linksCursor?: ProgramLinkCursor; conversionsCursor?: ProgramConversionCursor }
export interface ProgramPayoutInput { operationId: string; programKey: string; currency: string; amountMinor: bigint }
export interface ProgramBrowserClient {
  read(input: ProgramReadInput): Promise<unknown>
  enroll(input: EnrollAffiliateInput): Promise<unknown>
  createLink(input: CreateProgramLinkInput): Promise<unknown>
  setLinkActive(input: SetProgramLinkActiveInput): Promise<unknown>
  requestPayout(input: ProgramPayoutInput): Promise<unknown>
  cancelPayout(payoutId: string): Promise<unknown>
  mature(programKey: string, currency: string): Promise<unknown>
}
export interface ProgramProviderProps {
  client: ProgramBrowserClient; userId: string; scopeKey: string; initialData?: ProgramWorkspace | null; children: ReactNode
}
export interface ProgramBindingState {
  data: ProgramWorkspace | null
  /** A call to your server is running. */
  pending: boolean
  /** Nobody knows how the last change ended. Call `reload` before the next one. */
  needsReload: boolean
  error: ProgramBindingError | null
  reload(input?: ProgramReadInput): Promise<ProgramWorkspace>
  enroll(input: EnrollAffiliateInput): Promise<ProgramWorkspace>
  createLink(input: CreateProgramLinkInput): Promise<ProgramWorkspace>
  setLinkActive(input: SetProgramLinkActiveInput): Promise<ProgramWorkspace>
  requestPayout(input: ProgramPayoutInput): Promise<ProgramWorkspace>
  cancelPayout(payoutId: string): Promise<ProgramWorkspace>
  mature(programKey: string, currency: string): Promise<ProgramWorkspace>
}
