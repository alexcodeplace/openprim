import { afterEach, describe, expect, it, vi } from 'vitest'
import { isVoucherCodeError } from '../errors.js'
import { createVoucherCodes, type VoucherCodeTime } from './codes.js'

const VOUCHER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const codes = createVoucherCodes('s'.repeat(32))
const problem = (scanned: string) => codes.read(scanned).then(() => 'none', (error: unknown) => {
  if (isVoucherCodeError(error)) return error.code
  throw error
})
afterEach(() => { vi.useRealTimers() })

describe('createVoucherCodes', () => {
  it('reads what it signed, also with the line break of a scanner', async () => {
    const code = await codes.sign(VOUCHER.toUpperCase())
    expect(await codes.read(code)).toBe(VOUCHER)
    expect(await codes.read(`${code}\r\n`)).toBe(VOUCHER)
    // It fits into the address of a page as it is.
    expect(encodeURIComponent(code)).toBe(code)
  })

  it('ends when its time is over, and without a time it has no end', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const [short, always] = [await codes.sign(VOUCHER, { validFor: '5m' }), await codes.sign(VOUCHER)]
    vi.advanceTimersByTime(4 * 60_000)
    expect(await codes.read(short)).toBe(VOUCHER)
    vi.advanceTimersByTime(61_000)
    expect([await problem(short), await problem(always)]).toEqual(['VOUCHER_CODE_EXPIRED', 'none'])
    vi.advanceTimersByTime(1000 * 86_400_000)
    expect(await codes.read(always)).toBe(VOUCHER)
  })

  it.each([['30s', 30], ['12h', 43_200], ['7d', 604_800]] as const)('knows how long %s is', async (validFor, seconds) => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_700_000_000_000 })
    const code = await codes.sign(VOUCHER, { validFor })
    expect(Number(code.split('.')[1])).toBe(1_700_000_000 + seconds)
  })

  it('refuses everything that it did not sign', async () => {
    const [id, end, signature] = (await codes.sign(VOUCHER, { validFor: '5m' })).split('.')
    const foreign = await createVoucherCodes('t'.repeat(32)).sign(VOUCHER)
    for (const scanned of ['', VOUCHER, `${id}..${signature}`, `${OTHER}.${end}.${signature}`, `${id}.${Number(end) + 60}.${signature}`, `${id}.${end}.`,
      `${id}.${end}.${signature}.x`, foreign, null as unknown as string]) expect(await problem(scanned)).toBe('VOUCHER_CODE_INVALID')
  })

  it('refuses a weak secret, a time that makes no sense and an ID that is none', async () => {
    for (const secret of ['', 'short', undefined as unknown as string]) expect(() => createVoucherCodes(secret)).toThrow('openssl')
    for (const validFor of ['0m', '5', '5 m', '-5m', '5w', '1.5h']) await expect(codes.sign(VOUCHER, { validFor: validFor as VoucherCodeTime })).rejects.toThrow('validFor')
    await expect(codes.sign('voucher-1')).rejects.toThrow('ID of a voucher')
  })
})
