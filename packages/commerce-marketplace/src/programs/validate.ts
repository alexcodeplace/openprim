import { normalizeRelativeUrl } from '@openprim/util/relative-url'
import type { ConfiguredSecurityPipelineInput } from '@openprim/affiliate/security'
import type { Actor } from '@openprim/util/actor'
import { type Caller, callerOf } from '../caller.js'
import { readCursor } from '../cursor.js'
import type { ProgramKind } from './types.js'
import { ProgramError } from './errors.js'

export const CODE = /^[A-F0-9]{32}$/
export function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ProgramError('PROGRAM_INVALID_INPUT', field)
}
/** Null and nothing are the first page. */
export function cursor(value: string | null | undefined): { createdAt: Date; id: string } | undefined {
  if (value === undefined || value === null) return undefined
  const found = readCursor(value)
  if (!found) throw new ProgramError('PROGRAM_INVALID_INPUT', 'cursor')
  return found
}
export function text(value: unknown, field: string, max: number, empty = false): string {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.length) || /[\x00-\x1f\x7f]/.test(value)) {
    throw new ProgramError('PROGRAM_INVALID_INPUT', field)
  }
  return value
}
export function trimmed(value: unknown, field: string, max: number): string {
  const result = text(value, field, max)
  if (result.trim() !== result || !result.trim()) throw new ProgramError('PROGRAM_INVALID_INPUT', field)
  return result
}
export function identifier(value: unknown, field: string, max: number): string {
  const result = text(value, field, max)
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(result)) throw new ProgramError('PROGRAM_INVALID_INPUT', field)
  return result
}
export function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) {
    throw new ProgramError('PROGRAM_INVALID_INPUT', field)
  }
  return value.toLowerCase()
}
export function actor(value: Actor): Caller {
  object(value, 'actor')
  return callerOf(value, 'affiliate.manage', uuid)
}
/** A person, who acts for themselves. */
export function person(value: Actor): { userId: string } { return { userId: uuid(actor(value).userId, 'actor.userId') } }
export function kind(value: unknown): ProgramKind {
  if (value !== 'affiliate' && value !== 'referral') throw new ProgramError('PROGRAM_INVALID_INPUT', 'kind')
  return value
}
export function integer(value: unknown, field: string, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) throw new ProgramError('PROGRAM_INVALID_INPUT', field)
  return value
}
export function boolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new ProgramError('PROGRAM_INVALID_INPUT', field)
  return value
}
export function visitor(value: unknown): string {
  const result = text(value, 'visitorRef', 256)
  if (!/^[A-Za-z0-9_-]{22,256}$/.test(result)) throw new ProgramError('PROGRAM_INVALID_INPUT', 'visitorRef')
  return result
}
export function date(value: unknown, field: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new ProgramError('PROGRAM_INVALID_INPUT', field)
  return new Date(value.getTime())
}
/** Shared original path boundary; preserve native program error identity. */
export function target(value: unknown): string {
  try { return normalizeRelativeUrl(value) }
  catch { throw new ProgramError('PROGRAM_INVALID_INPUT', 'targetPath') }
}

function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length > 128) throw new ProgramError('PROGRAM_INVALID_INPUT', field)
  return value.map(item => trimmed(item, field, 200))
}
function header(value: unknown, field: string): string | null {
  return value === null ? null : text(value, field, 32, true)
}
export function security(value: ConfiguredSecurityPipelineInput): ConfiguredSecurityPipelineInput {
  object(value, 'security'); object(value.settings, 'security.settings'); object(value.secFetch, 'security.secFetch')
  const country = text(value.country, 'country', 2, true)
  if (country && !/^[A-Z]{2}$/.test(country)) throw new ProgramError('PROGRAM_INVALID_INPUT', 'country')
  const allowedCountries = strings(value.settings.allowedCountries, 'allowedCountries')
  if (allowedCountries.some(country => !/^[A-Z]{2}$/.test(country))) throw new ProgramError('PROGRAM_INVALID_INPUT', 'allowedCountries')
  const ipHash = text(value.ipHash, 'ipHash', 16)
  if (!/^[a-f0-9]{16}$/.test(ipHash)) throw new ProgramError('PROGRAM_INVALID_INPUT', 'ipHash')
  return { ipHash, country, refererUrl: text(value.refererUrl, 'refererUrl', 2048, true),
    userAgent: text(value.userAgent, 'userAgent', 2048, true),
    secFetch: { secFetchMode: header(value.secFetch.secFetchMode, 'secFetchMode'),
      secFetchDest: header(value.secFetch.secFetchDest, 'secFetchDest'), secFetchSite: header(value.secFetch.secFetchSite, 'secFetchSite') },
    settings: { brandKeywordBlocklist: strings(value.settings.brandKeywordBlocklist, 'brandKeywordBlocklist'),
      disallowedRefererHosts: strings(value.settings.disallowedRefererHosts, 'disallowedRefererHosts'),
      allowedCountries,
      couponDomains: strings(value.settings.couponDomains, 'couponDomains') },
  }
}
