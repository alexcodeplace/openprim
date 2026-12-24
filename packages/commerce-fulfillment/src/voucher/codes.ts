import { hmacSign, hmacVerify } from '@openprim/util/crypto'
import { VoucherCodeError } from '../errors.js'
import { UUID_RE } from '../types.js'

/** A number and a unit: `30s`, `5m`, `12h` or `7d`. */
export type VoucherCodeTime = `${number}${'s' | 'm' | 'h' | 'd'}`

export type VoucherCodes = {
  /**
   * The text for a QR code. Without `validFor` it works as long as the voucher itself, which is what you want on paper or in an email.
   * On a screen, show a new one every few minutes, with `validFor: '5m'`, so that a photo of it is soon of no use.
   */
  sign(voucherId: string, options?: { validFor?: VoucherCodeTime }): Promise<string>
  /** The ID of the voucher, for `redeemVoucher`. Throws `VoucherCodeError` for a code that is not yours, or is too old. */
  read(scanned: string): Promise<string>
}

const SECONDS = { s: 1, m: 60, h: 3600, d: 86_400 } as const

/** Codes that only you can make. `secret` is a text of yours: `openssl rand -hex 32`. With another one, all codes stop working. */
export function createVoucherCodes(secret: string): VoucherCodes {
  if (typeof secret !== 'string' || secret.length < 32) throw new TypeError('createVoucherCodes needs a secret with 32 characters or more: openssl rand -hex 32')
  /** Names what is signed, so that no other signature made with the same secret can pass for a voucher. */
  const signed = (voucherId: string, end: string) => `openprim-voucher:${voucherId}:${end}`
  return {
    async sign(voucherId, { validFor } = {}) {
      if (!UUID_RE.test(voucherId)) throw new TypeError('sign needs the ID of a voucher')
      const id = voucherId.toLowerCase()
      const end = validFor === undefined ? '' : String(Math.floor(Date.now() / 1000) + secondsOf(validFor))
      return `${id}.${end}.${await hmacSign(signed(id, end), secret)}`
    },
    async read(scanned) {
      // A scanner can add a line break.
      const [id, end, signature, ...more] = typeof scanned === 'string' ? scanned.trim().split('.') : []
      if (!id || end === undefined || !signature || more.length > 0 || !(await hmacVerify(signed(id, end), secret, signature))) {
        throw new VoucherCodeError('VOUCHER_CODE_INVALID')
      }
      if (end !== '' && Number(end) * 1000 <= Date.now()) throw new VoucherCodeError('VOUCHER_CODE_EXPIRED')
      return id
    },
  }
}

function secondsOf(time: string): number {
  const [, count, unit] = /^([1-9]\d{0,5})([smhd])$/.exec(time) ?? []
  if (!count || !unit) throw new TypeError(`validFor is a number and a unit, such as '5m', and not ${JSON.stringify(time)}`)
  return Number(count) * SECONDS[unit as keyof typeof SECONDS]
}
