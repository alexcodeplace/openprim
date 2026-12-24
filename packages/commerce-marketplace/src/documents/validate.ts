import type { Actor } from '@openprim/util/actor'
import type { CustomerParty } from '@openprim/invoicing'
import type { MarketplaceDocumentPolicy, MarketplaceDocumentRule, MarketplaceInvoiceScope,
  MarketplaceIssuerAudience, SelectSellerInvoiceIssuerInput } from './types.js'
import { type Caller, callerOf } from '../caller.js'
import { readCursor } from '../cursor.js'
import * as native from '../settlement/validate.js'
import { copied, invalid, MarketplaceDocumentError } from './errors.js'

export const uuid = (value: unknown, field: string): string => copied(() => native.uuid(value, field))
export const text = (value: unknown, field: string, max = 200): string => copied(() => native.text(value, field, max))
export const currency = (value: unknown): string => copied(() => native.currency(value))
export const date = (value: unknown, field: string): Date => copied(() => native.date(value, field))
export const limit = (value: unknown): number => copied(() => native.integer(value, 'limit', 100, 1))
export const hash = native.hash
export function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid(field)
}
/** Null and nothing are the first page. */
export function cursor(value: string | null | undefined): { createdAt: Date; id: string } | undefined {
  return value === undefined || value === null ? undefined : readCursor(value) ?? invalid('cursor')
}
export function actor(value: Actor): Caller {
  object(value, 'actor')
  return callerOf(value, 'vendors.manage', uuid)
}
/** A person, such as the owner of a shop. */
export function person(value: Actor): { userId: string } { return { userId: uuid(actor(value).userId, 'actor.userId') } }
export function admin(value: Actor): void {
  if (!actor(value).isAdmin) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_FORBIDDEN')
}
export function id(value: unknown, field: string, maximum = 128): string {
  const result = text(value, field, maximum)
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(result)) invalid(field)
  return result
}
export function scope(value: MarketplaceInvoiceScope): MarketplaceInvoiceScope {
  object(value, 'scope')
  return { marketplaceKey: id(value.marketplaceKey, 'marketplaceKey', 32) }
}
export function audience(value: MarketplaceIssuerAudience): MarketplaceIssuerAudience {
  if (value !== 'seller' && value !== 'platform') invalid('audience')
  return value
}
export function language(value: unknown): string {
  const result = text(value, 'language', 35)
  if (!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(result)) invalid('language')
  return result
}
export function rule(value: MarketplaceDocumentRule): MarketplaceDocumentRule {
  object(value, 'rule')
  if (value.mode !== 'seller' && value.mode !== 'platform') invalid('rule.mode')
  if (value.documentType !== 'invoice' && value.documentType !== 'invoice_receipt') invalid('rule.documentType')
  if (!['cash', 'bank_transfer', 'credit_card', 'app', 'other'].includes(value.externalPaymentMethod)) invalid('rule.externalPaymentMethod')
  const platformIssuerId = value.platformIssuerId === null ? null : uuid(value.platformIssuerId, 'platformIssuerId')
  if ((value.mode === 'platform') !== (platformIssuerId !== null)) invalid('platformIssuerId')
  return { currency: currency(value.currency), language: language(value.language), mode: value.mode,
    documentType: value.documentType, platformIssuerId, externalPaymentMethod: value.externalPaymentMethod }
}
export function policy(value: MarketplaceDocumentPolicy): MarketplaceDocumentPolicy {
  object(value, 'policy')
  if (!Array.isArray(value.rules) || !value.rules.length || value.rules.length > 32) invalid('rules')
  const rules = Array.from(value.rules, rule)
  if (new Set(rules.map(item => item.currency)).size !== rules.length) invalid('rules')
  return { ...scope(value), version: id(value.version, 'version'), rules }
}
export function selection(value: SelectSellerInvoiceIssuerInput): SelectSellerInvoiceIssuerInput {
  object(value, 'input')
  return { operationId: id(value.operationId, 'operationId'), issuerId: uuid(value.issuerId, 'issuerId'),
    currency: currency(value.currency), language: language(value.language) }
}
export function party(value: unknown): CustomerParty {
  object(value, 'party')
  const result: CustomerParty = { name: text(value.name, 'party.name', 300) }
  if (value.email !== undefined) {
    result.email = text(value.email, 'party.email', 254)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)) invalid('party.email')
  }
  if (value.taxId !== undefined) result.taxId = text(value.taxId, 'party.taxId', 100)
  return result
}
