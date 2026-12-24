import type { ConfiguredSecurityPipelineInput } from '@openprim/affiliate/security'

export interface ProgramActor { userId: string; isAdmin?: boolean }
export type EnrollmentStatus = 'active' | 'suspended' | 'revoked'
export type ProgramKind = 'affiliate' | 'referral'
export interface ProgramEnrollment {
  id: string
  userId: string
  status: EnrollmentStatus
  termsVersion: string
  termsAcceptedAt: Date
  enrolledAt: Date
  suspendedAt: Date | null
  suspensionReason: string | null
}
export interface ProgramLink {
  id: string
  ownerUserId: string
  programKey: string
  kind: ProgramKind
  code: string
  targetPath: string
  active: boolean
  createdAt: Date
}
export interface ProgramLinkCursor { createdAt: Date; id: string }
export interface ProgramLinkPage { items: ProgramLink[]; nextCursor: ProgramLinkCursor | null }
export interface ProgramAttribution {
  receiptId: string
  linkId: string
  programKey: string
  kind: ProgramKind
  beneficiaryUserId: string
  targetPath: string
  clickedAt: Date
  expiresAt: Date
}
export type ProgramClickResult =
  | { accepted: false; codes: string[] }
  | { accepted: true; receiptId: string; expiresAt: Date; codes: string[] }
export interface EnrollAffiliateInput { accepted: true; termsVersion: string }
export interface SetAffiliateEnrollmentStatusInput { ownerUserId: string; status: EnrollmentStatus; reason: string | null }
export interface CreateProgramLinkInput { operationId: string; programKey: string; kind: ProgramKind; targetPath: string }
export interface SetProgramLinkActiveInput { linkId: string; active: boolean }
export interface ListProgramLinksInput { ownerUserId: string; programKey?: string; limit: number; cursor?: ProgramLinkCursor }
export interface RecordProgramClickInput {
  code: string
  visitorRef: string
  operationId: string
  windowSeconds: number
  security: ConfiguredSecurityPipelineInput
}
export interface ResolveProgramAttributionInput {
  receiptId: string
  visitorRef: string
  programKey: string
  model: 'first-click' | 'last-click'
}
