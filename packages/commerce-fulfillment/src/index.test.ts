import { describe, expect, it } from 'vitest'
import * as fulfillment from './index.js'
import * as testing from './testing.js'

describe('@openprim/commerce-fulfillment public barrels', () => {
  it('exports every named core symbol from the root barrel', () => {
    for (const name of [
      'fulfillOrder',
      'pushSchema',
      'isFulfillmentMigrateError',
      'FulfillmentMigrateError',
      'accessGrant',
      'voucher',
      'shipment',
      'carrierWebhookEvent',
      'fulfillmentSchema',
      'fulfillmentDbSchema',
      'FulfillmentValidationError',
      'VoucherAlreadyRedeemedError',
      'VoucherCodeError',
      'VoucherExpiredError',
      'VoucherWrongVendorError',
      'VoucherRefundedError',
      'DownloadRefundedError',
      'LabelPurchaseError',
      'UnfulfillableLineError',
      'DownloadNotFoundError',
      'isFulfillmentValidationError',
      'isVoucherAlreadyRedeemedError',
      'isVoucherCodeError',
      'isVoucherExpiredError',
      'isVoucherWrongVendorError',
      'isVoucherRefundedError',
      'isDownloadRefundedError',
      'isLabelPurchaseError',
      'isUnfulfillableLineError',
      'isDownloadNotFoundError',
      'UUID_RE',
      'assertUuid',
      'assertPositiveInt',
      'normalizeEmail',
      'ownerKeyOf',
      'VOUCHER_STATES',
      'SHIPMENT_STATUSES',
      'grantDigitalAccess',
      'issueDownloadToken',
      'decideRedemption',
      'createVoucherCodes',
      'issueVoucher',
      'redeemVoucher',
      'createShipment',
      'buyShippingLabel',
      'handleCarrierWebhook',
      'markSent',
      'isManualShipmentError',
      'trackShipment',
    ]) {
      expect(fulfillment, `missing export: ${name}`).toHaveProperty(name)
      expect((fulfillment as Record<string, unknown>)[name], `${name} is undefined`).toBeDefined()
    }

    expect(typeof fulfillment.fulfillOrder).toBe('function')
    expect(typeof fulfillment.grantDigitalAccess).toBe('function')
    expect(typeof fulfillment.issueVoucher).toBe('function')
    expect(typeof fulfillment.createShipment).toBe('function')
    expect(
      fulfillment.isUnfulfillableLineError(
        new fulfillment.UnfulfillableLineError({
          orderId: 'o-1',
          lineId: 'l-1',
          kind: 'unknown',
        }),
      ),
    ).toBe(true)
  })

  it('exports testing subpath symbols', () => {
    for (const name of [
      'createMemoryCarrierAdapter',
      'createMemoryStorageAdapter',
      'createMemoryFulfillmentPorts',
      'DEFAULT_MEMORY_ADDRESS',
    ]) {
      expect(testing, `missing export: ${name}`).toHaveProperty(name)
      expect((testing as Record<string, unknown>)[name], `${name} is undefined`).toBeDefined()
    }
  })
})
