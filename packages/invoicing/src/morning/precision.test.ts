import { describe, expect, it, vi } from 'vitest'
import { MorningProvider, createMorningClient } from './index.js'
import { createDocumentSpec, createReceiptDocumentSpec } from '../test-fixture.js'

const credentials = () => ({ apiUser: crypto.randomUUID(), apiPass: crypto.randomUUID() })
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
function transport() {
  return vi.fn<typeof fetch>().mockResolvedValueOnce(json({ token: 'original-offline-token' }))
    .mockResolvedValueOnce(json({ id: crypto.randomUUID(), number: 1, url: 'https://documents.example/original' }))
}

describe('original Morning exact JSON minor units', () => {
  it.each([9007199254740991n, -9007199254740991n])('refuses in-range but lossy amount %s before token or document request', async amount => {
    const fetcher = transport(), provider = new MorningProvider({ fetch: fetcher }), spec = createDocumentSpec('original-lossy-wire')
    spec.lineItems[0]!.unitAmountMinor = amount; spec.lineItems[0]!.quantity = 1
    await expect(provider.issue(credentials(), spec)).rejects.toMatchObject({ code: 'PROVIDER_REJECTED', issued: 'no',
      message: 'Morning document amount cannot be represented as exact JSON minor units' })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it.each(['JPY', 'ISK', 'KWD'])('refuses %s, which has no two decimals, before token or document request', async currency => {
    const fetcher = transport(), provider = new MorningProvider({ fetch: fetcher })
    await expect(provider.issue(credentials(), { ...createDocumentSpec('other-decimals'), currency })).rejects.toMatchObject({ code: 'UNSUPPORTED', issued: 'no' })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('rejects lossy payment evidence even when its constituent line amounts are representable', async () => {
    const fetcher = transport(), provider = new MorningProvider({ fetch: fetcher }), spec = createReceiptDocumentSpec('original-payment-wire')
    const line = { ...spec.lineItems[0]!, quantity: 1, taxTreatment: 'inclusive' as const, vatRateBasisPoints: 0 }
    spec.lineItems = [{ ...line, unitAmountMinor: 9007199254740900n }, { ...line, unitAmountMinor: 91n }]
    spec.payments![0]!.amountMinor = 9007199254740991n
    await expect(provider.issue(credentials(), spec)).rejects.toMatchObject({ code: 'PROVIDER_REJECTED', issued: 'no',
      message: 'payments[].amountMinor cannot be represented as exact JSON minor units' })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('does not allow a direct initialized client to submit a changed original unit amount', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ id: crypto.randomUUID(), number: 1, url: 'https://documents.example/original' }))
    const client = createMorningClient({ fetch: fetcher }), spec = createDocumentSpec('original-direct-wire')
    spec.lineItems[0]!.unitAmountMinor = 9007199254740991n
    await expect(client.createDocument('original-offline-token', spec)).rejects.toMatchObject({ code: 'PROVIDER_REJECTED', issued: 'no' })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it.each([[1n, '0.01'], [-101n, '-1.01'], [101n, '1.01'], [9007199254740900n, '90071992547409'],
    [9007199254740990n, '90071992547409.9']] as const)('preserves the exact existing JSON spelling for representable %s', async (amount, wire) => {
    const fetcher = transport(), provider = new MorningProvider({ fetch: fetcher }), spec = createDocumentSpec('original-exact-wire')
    spec.lineItems[0]!.unitAmountMinor = amount; spec.lineItems[0]!.quantity = 1
    await expect(provider.issue(credentials(), spec)).resolves.toHaveProperty('documentId')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(String(fetcher.mock.calls[1]![1]!.body)).toContain('"price":' + wire + ',')
  })
})
