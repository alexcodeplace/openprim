import type { EnrollAffiliateInput, CreateProgramLinkInput, SetProgramLinkActiveInput } from '@openprim/commerce-marketplace/programs'
import type { ProgramReadInput, ProgramPayoutInput } from './types.js'
import { invalid } from './errors.js'
import * as v from './value.js'

export function read(value: ProgramReadInput = {}): ProgramReadInput {
  const row = v.object(v.copied(value)), result: ProgramReadInput = {}
  if (row.programKey !== undefined) result.programKey = v.id(row.programKey, 64)
  if (row.linksCursor !== undefined) { const cursor = v.cursor(row.linksCursor); if (cursor === null) invalid(); result.linksCursor = cursor }
  if (row.conversionsCursor !== undefined) { const cursor = v.cursor(row.conversionsCursor); if (cursor === null) invalid(); result.conversionsCursor = cursor }
  return result
}
export function enroll(value: EnrollAffiliateInput): EnrollAffiliateInput {
  const row = v.object(v.copied(value))
  if (row.accepted !== true) invalid()
  return { accepted: true, termsVersion: v.text(row.termsVersion, 128) }
}
export function link(value: CreateProgramLinkInput): CreateProgramLinkInput {
  const row = v.object(v.copied(value))
  return { operationId: v.id(row.operationId), programKey: v.id(row.programKey, 64), kind: v.choice(row.kind, ['affiliate', 'referral']), targetPath: v.target(row.targetPath) }
}
export function active(value: SetProgramLinkActiveInput): SetProgramLinkActiveInput {
  const row = v.object(v.copied(value)); return { linkId: v.uuid(row.linkId), active: v.flag(row.active) }
}
export function payout(value: ProgramPayoutInput): ProgramPayoutInput {
  const row = v.object(v.copied(value)), amountMinor = v.money(row.amountMinor)
  if (amountMinor === 0n) invalid()
  return { operationId: v.id(row.operationId), programKey: v.id(row.programKey, 64), currency: v.currency(row.currency), amountMinor }
}
