import type { MailAdapter } from '@openprim/mail'
import { createMail } from '@openprim/mail'
import { timingSafeEqual } from '@openprim/util/crypto'
import { hashToken } from '@openprim/util/tokens'
import type { RateLimit } from './types.js'

export type OtpRecord = {
  codeHash: string
  expiresAt: number
  attempts: number
}

/**
 * Host-implemented. `chargeAttempt` and `consume` must each be one atomic operation, because guesses can arrive at
 * the same moment: with a separate read and write, all of them would count as the first. Use SQL or a Durable Object;
 * an eventually consistent key-value store cannot implement this.
 */
export type OtpStore = {
  get(key: string): Promise<OtpRecord | null>
  /** Stores the code, replacing an earlier one for the same key. */
  set(key: string, record: OtpRecord): Promise<void>
  /**
   * `UPDATE … SET attempts = attempts + 1 WHERE key = $1 AND code_hash = $2 AND attempts < $3`.
   * True only if it changed a row.
   */
  chargeAttempt(key: string, codeHash: string, maxAttempts: number): Promise<boolean>
  /** `DELETE … WHERE key = $1 AND code_hash = $2`. True only if it deleted a row, so a code works once. */
  consume(key: string, codeHash: string): Promise<boolean>
  /**
   * Optional: makes the `codeHash` for a code. Use an HMAC with a secret that is not in the database, because whoever reads a plain
   * hash can try all million codes. Without this method the hash is SHA-256.
   */
  hashOtp?(key: string, code: string): Promise<string>
}

export type OtpEmailConfig = {
  mail: MailAdapter
  store: OtpStore
  from: string
  ttlMs?: number
  maxAttempts?: number
  /**
   * Asked before a code is issued, with the address in the key. Every new code comes with a full set of attempts, so this limit also bounds how
   * many guesses one address gets.
   */
  rateLimit?: RateLimit
}

export class OtpError extends Error {}

/** Not one plain address. */
class OtpAddressError extends OtpError {
  get publicError() { return { code: 'OTP_EMAIL_INVALID', status: 422 } }
  override readonly name = 'OtpAddressError'
  readonly field = 'email'
}

class OtpRateLimitedError extends OtpError {
  get publicError() { return { code: 'RATE_LIMITED', status: 429 } }
  override readonly name = 'OtpRateLimitedError'
}

export class OtpExpiredError extends OtpError {
  get publicError() { return { code: 'OTP_EXPIRED', status: 400 } }
  override readonly name = 'OtpExpiredError'
}

export class OtpAttemptsExceededError extends OtpError {
  get publicError() { return { code: 'OTP_ATTEMPTS_EXCEEDED', status: 429 } }
  override readonly name = 'OtpAttemptsExceededError'
}

// Largest multiple of 1e6 that fits in a u32 — rejection-sample above it to avoid modulo bias.
const CODE_REJECT_LIMIT = 4_294_000_000

function randomCode(): string {
  let n: number
  do {
    n = crypto.getRandomValues(new Uint32Array(1))[0]!
  } while (n >= CODE_REJECT_LIMIT)
  return String(n % 1_000_000).padStart(6, '0')
}

// One bare address. "Name <a@b.c>" or a list would reach the same mailbox under another key.
const BARE_ADDRESS = /^[^\s<>,;:"()[\]\\@]+@[^\s<>,;:"()[\]\\@]+$/

function normalizeEmail(email: string): string | null {
  const normalized = email.trim().toLowerCase()
  return normalized.length <= 254 && BARE_ADDRESS.test(normalized) ? normalized : null
}

export function createOtpEmail(config: OtpEmailConfig) {
  const mail = createMail(config.mail)
  const ttlMs = config.ttlMs ?? 10 * 60 * 1000
  const maxAttempts = config.maxAttempts ?? 5
  const hashOf = (email: string, code: string) => (config.store.hashOtp ? config.store.hashOtp(email, code) : hashToken(code))

  return {
    async issueAndSend(
      rawEmail: string,
      message: { subject: string; text: string },
    ): Promise<{ expiresAt: number }> {
      const email = normalizeEmail(rawEmail)
      if (!email) throw new OtpAddressError('invalid email address')
      if (config.rateLimit && !(await config.rateLimit.limit({ key: `auth:code:${email}` })).success) {
        throw new OtpRateLimitedError('rate limited')
      }
      const code = randomCode()
      const codeHash = await hashOf(email, code)
      const expiresAt = Date.now() + ttlMs
      await config.store.set(email, { codeHash, expiresAt, attempts: 0 })
      await mail.send({
        from: config.from,
        to: email,
        subject: message.subject,
        text: message.text.replace(/\{\{code\}\}/g, code),
      })
      return { expiresAt }
    },

    async verify(rawEmail: string, code: string): Promise<boolean> {
      const email = normalizeEmail(rawEmail)
      const record = email && (await config.store.get(email))
      if (!email || !record) return false
      if (Date.now() > record.expiresAt) {
        await config.store.consume(email, record.codeHash)
        throw new OtpExpiredError('otp expired')
      }
      // Charge the attempt BEFORE comparing — an aborted/crashed verify must not be a free guess.
      if (!(await config.store.chargeAttempt(email, record.codeHash, maxAttempts))) {
        const current = await config.store.get(email)
        // The code was used or replaced in the meantime.
        if (current?.codeHash !== record.codeHash) return false
        throw new OtpAttemptsExceededError('otp attempts exceeded')
      }
      if (!timingSafeEqual(await hashOf(email, code), record.codeHash)) return false
      return config.store.consume(email, record.codeHash)
    },
  }
}
