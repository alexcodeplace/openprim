import type { AntiSpamConfig, AntiSpamVerdict, ChallengeAdapter, FormDef } from './types.js'
import { verifyRenderToken } from './render-token.js'
import { isFieldValue } from './validate.js'

export type { AntiSpamConfig, AntiSpamVerdict, ChallengeAdapter }
export { issueRenderToken } from './render-token.js'

/**
 * Run the configured anti-spam checks. Returns a verdict — the CALLER decides reject-vs-quarantine.
 * Policy is FLAG, not silently drop (data-loss floor): `recordSubmission` stores spam=true.
 * The time-trap reads `ageMs` from the signed render token, never a client `renderedAt`.
 */
export async function checkAntiSpam(
  form: FormDef,
  raw: Record<string, unknown>,
  ctx: { renderToken?: string; secret?: string; now: number; challengeToken?: string; ip?: string },
): Promise<AntiSpamVerdict> {
  const cfg = form.antispam
  if (!cfg) return { ok: true }

  // 1. honeypot — a trap field that must stay empty
  if (cfg.honeypot) {
    const v = raw[cfg.honeypot]
    if (v !== undefined && v !== null && (!isFieldValue(v) || String(v) !== '')) {
      return { ok: false, reason: 'honeypot' }
    }
  }

  // 2. time-trap — signed render token; age from verifyRenderToken, never a client renderedAt
  if (cfg.minFillMs !== undefined) {
    if (!ctx.renderToken || !ctx.secret) return { ok: false, reason: 'bad-token' }
    const v = await verifyRenderToken(ctx.secret, ctx.renderToken, ctx.now)
    if (!v.ok || v.ageMs === undefined) return { ok: false, reason: 'bad-token' }
    if (v.ageMs < cfg.minFillMs) return { ok: false, reason: 'too-fast' }
  }

  // 3. challenge adapter (captcha/turnstile) — adopter-supplied, never bundled
  if (cfg.challenge) {
    const passed = await cfg.challenge.verify(ctx.challengeToken ?? '', { ip: ctx.ip })
    if (!passed) return { ok: false, reason: 'challenge-failed' }
  }

  return { ok: true }
}
