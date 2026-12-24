import type { FraudAdapter, SignupCtx, FraudSignal, AdapterConfig } from '../types.js'

/**
 * Twilio Lookup behind env var gate.
 * Default OFF (enabled:false in default config).
 * Requires TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN in env.
 */
export const phoneLinetypeAdapter: FraudAdapter<SignupCtx> = {
  key: 'phone-linetype',
  points: ['SIGNUP'],
  async evaluate(ctx: SignupCtx, cfg: AdapterConfig): Promise<FraudSignal | null> {
    // Off by default — requires explicit enable + Twilio credentials
    if (!cfg.enabled) return null
    const phone = ctx.refereePhone
    if (!phone) return null

    const accountSid = (cfg.params?.['twilioAccountSid'] as string | undefined)
    const authToken = (cfg.params?.['twilioAuthToken'] as string | undefined)
    if (!accountSid || !authToken) {
      console.warn('[phone-linetype] adapter enabled but Twilio credentials not in params — skipping')
      return null
    }

    try {
      const url = `https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(phone)}?Fields=line_type_intelligence`
      const res = await fetch(url, {
        redirect: 'manual',
        headers: { Authorization: `Basic ${btoa(`${accountSid}:${authToken}`)}` },
      })
      if (!res.ok) return null
      const data = await res.json() as { line_type_intelligence?: { type?: string } }
      const lineType = data.line_type_intelligence?.type
      if (!lineType) return null

      const VOIP_TYPES = ['voip', 'virtual', 'toll-free']
      if (!VOIP_TYPES.includes(lineType.toLowerCase())) return null

      return {
        adapter: 'phone-linetype',
        action: 'flag',
        codes: ['VOIP_PHONE_NUMBER'],
        detail: { lineType, phone: phone.slice(-4) },
      }
    } catch {
      return null
    }
  },
}
