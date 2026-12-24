import type { PreparePurchaseInput, PurchaseAttributionFacts, PurchaseMarket, PurchaseRewardProgram } from '../purchase.js'
import * as shared from '../settlement/validate.js'
import type { ConnectInvoiceIssuerInput, InvoiceIssuerKeyring, InvoiceIssuerVerifier } from '@openprim/invoicing/issuers'
import type { InvoiceDocumentRuntime } from '@openprim/invoicing/documents'
import type { MarketplaceDocumentDependencies } from './types.js'
import type { MarketplaceDocumentsSchema } from './schema.js'
import { invalid } from './errors.js'
import * as v from './validate.js'

/** Finite copies protect asynchronous composition; exact credential/crypto validation stays in invoicing. */
function record(value: unknown, field: string): Record<string, string> {
  v.object(value, field)
  const entries = Object.entries(value)
  if (!entries.length || entries.length > 32) invalid(field)
  return Object.fromEntries(entries.map(([key, item]) => {
    if (key.length > 100 || ['__proto__', 'prototype', 'constructor'].includes(key)
      || typeof item !== 'string' || item.length > 4096) invalid(field)
    return [key, item]
  }))
}
function codes(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 32) invalid(field)
  return Array.from(value, item => v.text(item, field, 35))
}
export function connection(value: ConnectInvoiceIssuerInput): ConnectInvoiceIssuerInput {
  v.object(value, 'input')
  return { operationId: v.id(value.operationId, 'operationId'), provider: v.text(value.provider, 'provider', 64),
    credentials: record(value.credentials, 'credentials'), currencies: codes(value.currencies, 'currencies'), languages: codes(value.languages, 'languages') }
}
export function keyring(value: InvoiceIssuerKeyring): InvoiceIssuerKeyring {
  v.object(value, 'keyring')
  return { activeKeyId: v.id(value.activeKeyId, 'keyring.activeKeyId', 64), keys: record(value.keys, 'keyring.keys') }
}
export function verifier(value: InvoiceIssuerVerifier): InvoiceIssuerVerifier {
  if (!value || typeof value.verify !== 'function') invalid('verifier')
  return { provider: v.text(value.provider, 'provider', 64), verify: value.verify.bind(value) }
}
export function runtime(value: InvoiceDocumentRuntime): InvoiceDocumentRuntime {
  v.object(value, 'runtime'); v.object(value.provider, 'provider')
  if (!value.provider.adapter || typeof value.provider.adapter.issue !== 'function') invalid('provider.issue')
  const supplied = value.provider.reader
  if (supplied !== undefined && (!supplied || typeof supplied.read !== 'function')) invalid('provider.read')
  return { keyring: keyring(value.keyring), provider: { name: v.text(value.provider.name, 'provider.name', 64),
    adapter: { issue: value.provider.adapter.issue.bind(value.provider.adapter) },
    ...(supplied === undefined ? {} : { reader: { read: supplied.read.bind(supplied) } }) } }
}
export function dependencies<S extends MarketplaceDocumentsSchema>(value: MarketplaceDocumentDependencies<S>): MarketplaceDocumentDependencies<S> {
  v.object(value, 'dependencies')
  if (!value.parties || typeof value.parties.readBuyerParty !== 'function') invalid('parties')
  const purchase = value.purchase
  if (!purchase || !purchase.customers || typeof purchase.customers.lockCustomer !== 'function'
    || !purchase.vendors || typeof purchase.vendors.lockVendors !== 'function' || !purchase.tax || typeof purchase.tax.resolve !== 'function'
    || !purchase.commission || typeof purchase.commission.resolve !== 'function' || typeof purchase.fraudHost !== 'function') invalid('purchase')
  if (!Array.isArray(purchase.markets) || purchase.markets.length > 32 || !Array.isArray(purchase.programs) || purchase.programs.length > 32) invalid('purchase.config')
  const markets = Array.from(purchase.markets, (market: PurchaseMarket) => {
    v.object(market, 'market')
    const copyKeys = (value: unknown): string[] => {
      if (!Array.isArray(value) || value.length > 32) invalid('market')
      return Array.from(value, key => v.text(key, 'market', 128))
    }
    return { ...market, destinationCountries: copyKeys(market.destinationCountries), creditPurposes: copyKeys(market.creditPurposes), programKeys: copyKeys(market.programKeys) }
  })
  const programs = Array.from(purchase.programs, (program: PurchaseRewardProgram) => {
    v.object(program, 'program'); v.object(program.policy, 'program.policy')
    return { ...program, policy: { ...program.policy } }
  })
  return { policy: v.policy(value.policy), purchase: { ...purchase, markets, programs,
    customers: { lockCustomer: purchase.customers.lockCustomer.bind(purchase.customers) },
    vendors: { lockVendors: purchase.vendors.lockVendors.bind(purchase.vendors) },
    tax: { resolve: purchase.tax.resolve.bind(purchase.tax) }, commission: { resolve: purchase.commission.resolve.bind(purchase.commission) },
    fraudHost: purchase.fraudHost.bind(purchase) },
    parties: { readBuyerParty: value.parties.readBuyerParty.bind(value.parties) } }
}
/** Copy only the native purchase input; all pricing/reservation validation remains in that owner. */
export function purchaseInput(value: PreparePurchaseInput): PreparePurchaseInput {
  v.object(value, 'input')
  if (!Array.isArray(value.lines) || value.lines.length > 64 || !Array.isArray(value.deliveries) || value.deliveries.length > 64) invalid('purchase')
  const lines = Array.from(value.lines, line => {
    v.object(line, 'lines')
    return { variantId: v.uuid(line.variantId, 'variantId'), quantity: shared.integer(line.quantity, 'quantity', 2147483647, 1) }
  })
  const deliveries = Array.from(value.deliveries, item => {
    v.object(item, 'deliveries')
    return { vendorId: v.uuid(item.vendorId, 'vendorId'), serviceId: v.id(item.serviceId, 'serviceId') }
  })
  if (value.promotion !== null) v.object(value.promotion, 'promotion')
  if (value.credit !== null) v.object(value.credit, 'credit')
  return { operationId: v.id(value.operationId, 'operationId'), market: v.id(value.market, 'market'), lines, deliveries,
    destinationCountry: v.text(value.destinationCountry, 'destinationCountry', 2),
    address: value.address === null ? null : shared.address(value.address),
    promotion: value.promotion === null ? null : { code: v.text(value.promotion.code, 'code', 128), vendorId: value.promotion.vendorId === null ? null : v.uuid(value.promotion.vendorId, 'vendorId') },
    credit: value.credit === null ? null : { accountId: v.uuid(value.credit.accountId, 'accountId'), amountMinor: shared.money(value.credit.amountMinor, 'amountMinor', true) } }
}
export function attribution(value: PurchaseAttributionFacts): PurchaseAttributionFacts {
  v.object(value, 'attribution')
  if (!Array.isArray(value.receipts) || value.receipts.length > 32) invalid('receipts')
  return { visitorRef: v.text(value.visitorRef, 'visitorRef', 256), receipts: Array.from(value.receipts, item => {
    v.object(item, 'receipt')
    return { programKey: v.id(item.programKey, 'programKey'), receiptId: v.uuid(item.receiptId, 'receiptId') }
  }) }
}
