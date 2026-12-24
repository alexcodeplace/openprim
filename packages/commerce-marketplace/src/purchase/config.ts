import { copyProgramRewardPolicy } from '../conversions.js'
import type { ShippingService } from '@openprim/commerce-fulfillment/shipping'
import type { TaxRateEvidence } from '@openprim/tax/line-pricing'
import type { PurchaseDbSchema } from './schema.js'
import type { CheckoutCustomerFacts, CheckoutVendorFacts, PurchaseComposition, PurchaseMarket, PurchaseRewardProgram } from './types.js'
import { invalid, PurchaseError } from './errors.js'
import * as v from './validate.js'

export function market(value: PurchaseMarket): PurchaseMarket {
  v.object(value, 'market')
  const destinationCountries = v.array(value.destinationCountries, 'destinationCountries', 32, 1).map(v.country)
  const creditPurposes = v.array(value.creditPurposes, 'creditPurposes', 32).map(item => v.id(item, 'creditPurpose', 64))
  const programKeys = v.array(value.programKeys, 'programKeys', 32).map(item => v.id(item, 'programKey', 64))
  v.unique(destinationCountries, 'destinationCountries'); v.unique(creditPurposes, 'creditPurposes'); v.unique(programKeys, 'programKeys')
  return { key: v.id(value.key, 'market.key', 64), version: v.id(value.version, 'market.version', 64), currency: v.currency(value.currency),
    priceMode: v.choice(value.priceMode, ['inclusive', 'exclusive'], 'priceMode'), destinationCountries,
    holdSeconds: v.integer(value.holdSeconds, 'holdSeconds', 86400), provider: v.id(value.provider, 'provider', 80), creditPurposes, programKeys }
}
function program(value: PurchaseRewardProgram): PurchaseRewardProgram {
  v.object(value, 'program')
  const policy = copyProgramRewardPolicy(value.policy), programKey = v.id(value.programKey, 'programKey', 64)
  if (policy.programKey !== programKey) invalid('programKey')
  return { programKey, policy, source: v.choice(value.source, ['receipt', 'signup'], 'program.source'),
    budgetBasisPoints: v.integer(value.budgetBasisPoints, 'budgetBasisPoints', 10000, 0) }
}
/** Capture callbacks and bounded configuration before the first asynchronous identity or catalog read. */
export function composition<S extends PurchaseDbSchema>(value: PurchaseComposition<S>): PurchaseComposition<S> {
  v.object(value, 'deps')
  if (!value.customers || typeof value.customers.lockCustomer !== 'function' || !value.vendors || typeof value.vendors.lockVendors !== 'function'
    || !value.tax || typeof value.tax.resolve !== 'function' || !value.commission || typeof value.commission.resolve !== 'function') invalid('deps')
  const markets = v.array(value.markets, 'markets', 32).map(item => market(item as PurchaseMarket))
  const programs = v.array(value.programs, 'programs', 32).map(item => program(item as PurchaseRewardProgram))
  v.unique(markets.map(item => item.key), 'market.key'); v.unique(programs.map(item => item.programKey), 'programKey')
  const payments = v.array(value.payments ?? [], 'payments', 32).map(item => {
    const payment = item as NonNullable<PurchaseComposition<S>['payments']>[number]
    v.object(payment, 'payments')
    return { provider: v.id(payment.provider, 'payments.provider', 80), checkAmount: payment.checkAmount?.bind(payment) }
  })
  if (programs.length > 0 && typeof value.fraudHost !== 'function') invalid('fraudHost')
  if (programs.length > 0 && !value.fraudConfig) invalid('fraudConfig')
  return { customers: { lockCustomer: value.customers.lockCustomer.bind(value.customers) },
    vendors: { lockVendors: value.vendors.lockVendors.bind(value.vendors) }, tax: { resolve: value.tax.resolve.bind(value.tax) },
    commission: { resolve: value.commission.resolve.bind(value.commission) }, fraudHost: value.fraudHost?.bind(value), fraudConfig: value.fraudConfig, markets, programs, payments }
}
export function selectMarket<S extends PurchaseDbSchema>(deps: PurchaseComposition<S>, key: string, country: string): { market: PurchaseMarket; programs: PurchaseRewardProgram[] } {
  const market = deps.markets.find(item => item.key === key)
  if (!market || !market.destinationCountries.includes(country)) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'market')
  const programs = market.programKeys.map(key => {
    const found = deps.programs.find(item => item.programKey === key)
    if (!found || found.policy.currency !== market.currency) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'program')
    return found
  })
  if (programs.reduce((sum, item) => sum + item.budgetBasisPoints, 0) > 10000) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'programBudget')
  return { market, programs }
}
export function customer(value: CheckoutCustomerFacts, requested: string): CheckoutCustomerFacts {
  v.object(value, 'customer')
  const userId = v.uuid(value.userId, 'customer.userId')
  if (userId !== requested) throw new PurchaseError('PURCHASE_NOT_FOUND')
  return { userId, status: v.choice(value.status, ['active', 'suspended', 'closed'], 'customer.status'), isMember: v.flag(value.isMember, 'customer.isMember') }
}
function service(value: ShippingService): ShippingService {
  v.object(value, 'service')
  const countries = v.array(value.countries, 'service.countries', 249, 1).map(v.country)
  v.unique(countries, 'service.countries')
  const method = v.choice(value.method, ['delivery', 'pickup'], 'service.method')
  if (method !== 'pickup' && value.pickupLocationId !== undefined) invalid('pickupLocationId')
  return { id: v.id(value.id, 'service.id'), method, vendorId: value.vendorId === null ? null : v.uuid(value.vendorId, 'service.vendorId'),
    currency: v.currency(value.currency), priceMode: v.choice(value.priceMode, ['inclusive', 'exclusive'], 'service.priceMode'),
    amountMinor: v.money(value.amountMinor, 'service.amountMinor'), freeThresholdMinor: value.freeThresholdMinor === null ? null : v.money(value.freeThresholdMinor, 'service.freeThresholdMinor'),
    countries, ...(method === 'pickup' ? { pickupLocationId: v.id(value.pickupLocationId, 'pickupLocationId') } : {}) }
}
export function vendors(values: CheckoutVendorFacts[], requested: readonly string[]): CheckoutVendorFacts[] {
  const result = v.array(values, 'vendors', 64).map(value => {
    v.object(value, 'vendor')
    const services = v.array(value.services, 'services', 64).map(item => service(item as ShippingService))
    v.unique(services.map(item => item.id), 'service.id')
    const origin = v.address(value.origin), shippingOriginCountry = v.country(value.shippingOriginCountry)
    if (origin.country !== shippingOriginCountry) invalid('origin.country')
    return { vendorId: v.uuid(value.vendorId, 'vendorId'), ownerUserId: v.uuid(value.ownerUserId, 'ownerUserId'),
      status: v.choice(value.status, ['pending', 'approved', 'suspended'], 'vendor.status'),
      merchandiseFeeBasisPoints: v.integer(value.merchandiseFeeBasisPoints, 'merchandiseFeeBasisPoints', 10000, 0),
      shippingFeeBasisPoints: v.integer(value.shippingFeeBasisPoints, 'shippingFeeBasisPoints', 10000, 0), origin, shippingOriginCountry, services,
      ...(value.settlementPolicyRef === undefined ? {} : { settlementPolicyRef: v.uuid(value.settlementPolicyRef, 'settlementPolicyRef') }) }
  })
  v.unique(result.map(item => item.vendorId), 'vendorId')
  if (result.length !== requested.length || result.some(item => !requested.includes(item.vendorId))) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'vendor')
  return result
}
export function tax(value: { rate: TaxRateEvidence; collector: 'platform' | 'vendor' }): { rate: TaxRateEvidence; collector: 'platform' | 'vendor' } {
  v.object(value, 'tax'); v.object(value.rate, 'rate')
  return { collector: v.choice(value.collector, ['platform', 'vendor'], 'collector'), rate: {
    basisPoints: v.integer(value.rate.basisPoints, 'basisPoints', 1000000, 0),
    jurisdiction: v.text(value.rate.jurisdiction, 'jurisdiction', 128), ruleRef: v.text(value.rate.ruleRef, 'ruleRef', 256),
  } }
}
