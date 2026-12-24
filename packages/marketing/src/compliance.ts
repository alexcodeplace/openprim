/**
 * Marketing compliance core — legal-grade hard floor.
 * The compliant path is the only path; adapters MUST route sends through here.
 */

import type { Campaign, ConsentRecord, SuppressionEntry } from './index.js'

export type ComplianceRegion = 'US' | 'EU' | 'IL' | (string & {})

export type SenderLegalDeclaration = {
  spf: boolean
  dkim: boolean
  dmarc: boolean
  physicalPostalAddress: string
  advertisingLabel: string
}

export type CampaignLegalContext = {
  region?: ComplianceRegion
  legal: SenderLegalDeclaration
  /**
   * HTTPS one-click unsubscribe URL (RFC 8058), optionally resolved per normalized recipient. Whoever has the link can unsubscribe
   * that person, so put a token in it that only your app can make, such as `hmacSign` from `@openprim/util/crypto`.
   */
  oneClickUnsubscribeUrl: string | ((email: string) => string | Promise<string>)
}

export type CompliantRecipientMessage = {
  email: string
  subject: string
  html: string
  text?: string
  headers: Record<string, string>
}

export type SendCampaignRefusal = {
  email: string
  /** `suppressed`, `unconfirmed-consent`, or `not-accepted` when mail or the provider refused this address. */
  code: string
  reason: string
}

export type CompliantSendResult = {
  sent: string[]
  refused: SendCampaignRefusal[]
  /**
   * May have the email or not. Brevo had it in the last 30 minutes already or Resend in the last 24 hours, and sent nothing now,
   * or the campaign stopped at this person without an answer from the provider.
   */
  unconfirmed: string[]
}

/** Who got a campaign that stopped halfway. */
export type StoppedCampaign = CompliantSendResult & {
  /** Nobody has sent it to these people. */
  remaining: string[]
}

/** Host-owned suppression + consent store (self-managed: authoritative; ESP: mirror for defense-in-depth). */
export interface ComplianceStore {
  isSuppressed(email: string): Promise<boolean>
  getConsent(email: string): Promise<ConsentRecord | null>
  setConsent(record: ConsentRecord): Promise<void>
  addSuppression(entry: SuppressionEntry): Promise<void>
  /** Full suppression list — backs the `syncSuppression` LCD verb; store MUST be enumerable. */
  listSuppressed(): Promise<SuppressionEntry[]>
}

export class ComplianceError extends Error {
  override readonly name = 'ComplianceError'

  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message)
  }
}

/**
 * A campaign stopped, and somebody has the email or may have it. Send it to `result.remaining`, because at Amazon SES, Postmark
 * and SendGrid everybody else would get it again. `cause` is why it stopped. With any other error nobody has the email.
 */
export class CampaignStoppedError extends Error {
  override readonly name = 'CampaignStoppedError'

  constructor(
    readonly result: StoppedCampaign,
    readonly cause: unknown,
  ) {
    super(`campaign stopped: ${result.sent.length} sent, ${result.unconfirmed.length} unconfirmed, ${result.remaining.length} remaining`)
  }
}

const IL_PROMOTIONAL_LABEL = 'פרסומת'

const OPT_IN_REGIONS = new Set<ComplianceRegion>(['EU', 'IL'])

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function requiresDoubleOptIn(region?: ComplianceRegion): boolean {
  if (!region) return true
  return OPT_IN_REGIONS.has(region as ComplianceRegion)
}

/** Default-on IL/EU — records confirmed double-opt-in consent. */
export async function confirmDoubleOptIn(
  store: ComplianceStore,
  email: string,
  region?: ComplianceRegion,
  now: () => string = () => new Date().toISOString(),
): Promise<ConsentRecord> {
  const normalized = normalizeEmail(email)
  const existing = (await store.getConsent(normalized)) ?? {
    email: normalized,
    doubleOptInConfirmed: false,
    trackingConsent: false,
  }

  const record: ConsentRecord = {
    ...existing,
    email: normalized,
    doubleOptInConfirmed: true,
    confirmedAt: existing.confirmedAt ?? now(),
    region: region ?? existing.region,
  }

  await store.setConsent(record)
  return record
}

export async function recordTrackingConsent(
  store: ComplianceStore,
  email: string,
  now: () => string = () => new Date().toISOString(),
): Promise<ConsentRecord> {
  const normalized = normalizeEmail(email)
  const existing = (await store.getConsent(normalized)) ?? {
    email: normalized,
    doubleOptInConfirmed: false,
    trackingConsent: false,
  }

  const record: ConsentRecord = {
    ...existing,
    email: normalized,
    trackingConsent: true,
    trackingConsentAt: existing.trackingConsentAt ?? now(),
  }

  await store.setConsent(record)
  return record
}

/** Pre-send legal gate — blocks campaigns missing required sender declarations. */
export function validatePreSendLegalGate(ctx: CampaignLegalContext): void {
  const { legal, region } = ctx

  if (!legal.spf || !legal.dkim || !legal.dmarc) {
    throw new ComplianceError(
      'campaign blocked: SPF, DKIM, and DMARC must all be declared on the sending domain',
      'missing-domain-auth',
    )
  }

  if (!legal.physicalPostalAddress?.trim()) {
    throw new ComplianceError(
      'campaign blocked: physical postal address is required',
      'missing-postal-address',
    )
  }

  if (!legal.advertisingLabel?.trim()) {
    throw new ComplianceError(
      'campaign blocked: advertising label is required',
      'missing-advertising-label',
    )
  }

  if (region === 'IL' && !legal.advertisingLabel.includes(IL_PROMOTIONAL_LABEL)) {
    throw new ComplianceError(
      `campaign blocked: IL promotional mail requires the "${IL_PROMOTIONAL_LABEL}" advertising label`,
      'missing-il-promotional-label',
    )
  }
}

/**
 * Amazon SES takes 996 characters for the name and the value of a header, and a line of an email holds 998. Without the name and
 * the brackets, this is what is left for the link: https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_MessageHeader.html
 */
const MOST_LINK_CHARACTERS = 996 - 'List-Unsubscribe<>'.length

/** RFC 8058 one-click unsubscribe headers — injected on every compliant send. */
export function buildRfc8058Headers(oneClickUnsubscribeUrl: string): Record<string, string> {
  const link = oneClickUnsubscribeUrl.trim()
  if (!link) {
    throw new ComplianceError('one-click unsubscribe URL is required', 'missing-unsubscribe-url')
  }
  // RFC 8058 asks for HTTPS. In a link such as mailto: a > stays as it is, and it would end the link in the header.
  if (!URL.canParse(link) || new URL(link).protocol !== 'https:') {
    throw new ComplianceError('one-click unsubscribe URL is not an HTTPS URL', 'invalid-unsubscribe-url')
  }
  const url = new URL(link).href // in plain ASCII, whatever letters were in it
  if (url.length > MOST_LINK_CHARACTERS) {
    throw new ComplianceError(`one-click unsubscribe URL has more than ${MOST_LINK_CHARACTERS} characters`, 'unsubscribe-url-too-long')
  }
  return {
    'List-Unsubscribe': `<${url}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  }
}

export type TrackingOpts = {
  campaignId: string
  email: string
  trackingBaseUrl: string
  hasTrackingConsent: boolean
}

/** Tracking pixel + click redirect emitted ONLY when per-contact tracking consent is recorded. */
export function applyTracking(html: string, opts: TrackingOpts): string {
  if (!opts.hasTrackingConsent) {
    return stripTrackingArtifacts(html)
  }

  const pixelUrl = `${opts.trackingBaseUrl.replace(/\/$/, '')}/o/${encodeURIComponent(opts.campaignId)}/${encodeURIComponent(opts.email)}`
  const pixel = `<img src="${pixelUrl}" width="1" height="1" alt="" />`
  const withPixel = html.includes('</body>')
    ? html.replace('</body>', `${pixel}</body>`)
    : `${html}${pixel}`

  return withPixel.replace(
    /href="(https?:\/\/[^"]+)"/gi,
    (_match, url: string) =>
      `href="${opts.trackingBaseUrl.replace(/\/$/, '')}/c/${encodeURIComponent(opts.campaignId)}/${encodeURIComponent(opts.email)}?u=${encodeURIComponent(url)}"`,
  )
}

function stripTrackingArtifacts(html: string): string {
  return html
    .replace(/<img[^>]+src="[^"]*\/o\/[^"]*"[^>]*>/gi, '')
    .replace(/href="[^"]*\/c\/[^"]*\?u=([^"]+)"/gi, 'href="$1"')
}

export function assertRecipientEligible(
  email: string,
  consent: ConsentRecord | null,
  suppressed: boolean,
  region?: ComplianceRegion,
): SendCampaignRefusal | null {
  const normalized = normalizeEmail(email)

  if (suppressed) {
    return {
      email: normalized,
      code: 'suppressed',
      reason: 'recipient is on the suppression list',
    }
  }

  if (requiresDoubleOptIn(region) && !consent?.doubleOptInConfirmed) {
    return {
      email: normalized,
      code: 'unconfirmed-consent',
      reason: 'double opt-in is not confirmed for this recipient',
    }
  }

  return null
}

export type CompliantSendInput = {
  campaignId: string
  campaign: Campaign
  legal: CampaignLegalContext
  recipients: string[]
  trackingBaseUrl: string
}

/** Once a provider has refused this many people in a row, the fault is not with the addresses. */
const MOST_REFUSED_IN_A_ROW = 100

/**
 * Refusals of the whole account that come with the status of a refused address: a name at Amazon SES
 * (https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html), a number at Postmark
 * (https://postmarkapp.com/developer/api/overview) and a code at Brevo (https://developers.brevo.com/docs/how-it-works).
 */
const WHOLE_ACCOUNT = new Set<unknown>([
  'AccountSuspendedException', 'SendingPausedException', 'MailFromDomainNotVerifiedException', 'LimitExceededException',
  412, 413, 422, 1235, 1236, 1480,
  'account_under_validation', 'not_enough_credits', 'permission_denied',
])

/**
 * Whether mail or the provider refused this one address, so that the next one can still be fine. Providers do that with a
 * status of 400 or 422. Anything else concerns everybody: no answer, too many requests, a wrong key, no credit, or a campaign
 * without a subject. The errors of `@openprim/mail` are known by their names, since an app can have two copies of it.
 */
function isRefusedAddress(error: unknown): error is Error {
  const { name, field, retryable, status, cause } = (error ?? {}) as { name?: unknown; field?: unknown; retryable?: unknown; status?: unknown; cause?: unknown }
  if (name === 'MailValidationError') return field === 'to'
  const { name: kind, code } = (cause ?? {}) as { name?: unknown; code?: unknown }
  return name === 'MailProviderError' && retryable === false && (status === 400 || status === 422) && !WHOLE_ACCOUNT.has(kind) && !WHOLE_ACCOUNT.has(code)
}

/**
 * Resend has had this person's key in the last 24 hours, with another link or in a request that is still going on
 * (https://resend.com/docs/dashboard/emails/idempotency-keys). It sent nothing now, and the first email may have gone out.
 */
function hasHadKey(error: unknown): boolean {
  const { name, status } = (error ?? {}) as { name?: unknown; status?: unknown }
  return name === 'MailProviderError' && status === 409
}

/**
 * Whether this person may have the email although `sendOne` failed. Mail refuses a message before it sends it, a request with
 * the code `invalid_request` never left, and a provider that answers with a status from 400 to 499 took nothing, unless it ran
 * out of time (408). Anything else doesn't say. That goes for a refused connection too, since it can be the second try after
 * one that arrived.
 */
function mayHaveIt(error: unknown): boolean {
  const { name, status, cause } = (error ?? {}) as { name?: unknown; status?: unknown; cause?: { code?: unknown } }
  if (name === 'MailValidationError') return false
  return !(name === 'MailProviderError' && (cause?.code === 'invalid_request' || (typeof status === 'number' && status >= 400 && status < 500 && status !== 408)))
}

/**
 * Compliance-wrapped per-recipient send — suppression + consent gate, legal pre-check,
 * tracking-off-by-default, RFC 8058 header injection.
 *
 * Return what `mail.send()` gave you from `sendOne`, and an email that Brevo has had before is listed as unconfirmed.
 * An address that is refused stops nobody after it. An error that concerns everybody stops the campaign with a
 * CampaignStoppedError, which says who has the email, and so do 100 refusals by the provider in a row. While nobody can have
 * it, the error is thrown as it is, and so is the last refusal when the provider took nobody at all.
 */
export async function executeCompliantSend(
  store: ComplianceStore,
  input: CompliantSendInput,
  sendOne: (message: CompliantRecipientMessage) => Promise<unknown>,
): Promise<CompliantSendResult> {
  validatePreSendLegalGate(input.legal)

  const sent: string[] = []
  const refused: SendCampaignRefusal[] = []
  const unconfirmed: string[] = []

  const check = async (rawEmail: string) => {
    const email = normalizeEmail(rawEmail)
    const suppressed = await store.isSuppressed(email)
    const consent = await store.getConsent(email)
    const refusal = assertRecipientEligible(
      email,
      consent,
      suppressed,
      input.legal.region ?? input.campaign.region,
    )
    if (refusal) refused.push(refusal)
    return refusal ? null : { email, hasTrackingConsent: consent?.trackingConsent === true }
  }

  // Somebody who is on two lists, or is written in two ways, gets one email.
  const recipients = [...new Set(input.recipients.map(normalizeEmail))]

  // The links come first: one that an email can't carry stops the campaign before anybody has got it.
  const link = input.legal.oneClickUnsubscribeUrl
  let people: { email: string; headers: Record<string, string> }[] = []
  if (typeof link === 'string') {
    const headers = buildRfc8058Headers(link)
    people = recipients.map((email) => ({ email, headers }))
  } else {
    for (const recipient of recipients) {
      const person = await check(recipient)
      if (person) people.push({ email: person.email, headers: buildRfc8058Headers(await link(person.email)) })
    }
  }

  let lastRefusal: Error | undefined
  let refusalsInARow = 0
  const nobodyHasIt = () => sent.length + unconfirmed.length === 0
  for (const [place, { email, headers }] of people.entries()) {
    let asked = false
    try {
      // Right before the email, because somebody may have unsubscribed since the campaign began.
      const person = await check(email)
      if (!person) continue

      const html = applyTracking(input.campaign.html, {
        campaignId: input.campaignId,
        email,
        trackingBaseUrl: input.trackingBaseUrl,
        hasTrackingConsent: person.hasTrackingConsent,
      })

      asked = true
      const result = await sendOne({
        email,
        subject: input.campaign.subject,
        html,
        text: input.campaign.text,
        headers: { ...headers },
      })
      if ((result as { duplicate?: unknown } | null | undefined)?.duplicate) unconfirmed.push(email)
      else sent.push(email)
      refusalsInARow = 0
    } catch (error) {
      let listed = true // whether this person is in one of the lists by now, and so not one of the remaining
      if (asked && hasHadKey(error)) {
        unconfirmed.push(email)
        refusalsInARow = 0
        continue
      } else if (asked && isRefusedAddress(error)) {
        refused.push({ email, code: 'not-accepted', reason: error.message })
        // Mail knows by itself that this is no address, so that says nothing about the provider.
        if (error.name === 'MailValidationError') continue
        lastRefusal = error
        refusalsInARow += 1
        if (refusalsInARow < MOST_REFUSED_IN_A_ROW || place === people.length - 1) continue
      } else if (asked && mayHaveIt(error)) {
        unconfirmed.push(email)
      } else {
        listed = false
      }
      if (nobodyHasIt()) throw error
      const remaining = people.slice(listed ? place + 1 : place).map((person) => person.email)
      throw new CampaignStoppedError({ sent, refused, unconfirmed, remaining }, error)
    }
  }
  if (lastRefusal && nobodyHasIt()) throw lastRefusal

  return { sent, refused, unconfirmed }
}

/** In-memory ComplianceStore for tests and self-managed hosts without a wired DB yet. */
export function createMemoryComplianceStore(
  initial?: {
    suppressed?: SuppressionEntry[]
    consents?: ConsentRecord[]
  },
): ComplianceStore & {
  suppressed: SuppressionEntry[]
  consents: Map<string, ConsentRecord>
} {
  const suppressed = [...(initial?.suppressed ?? [])]
  const consents = new Map<string, ConsentRecord>()
  for (const record of initial?.consents ?? []) {
    consents.set(normalizeEmail(record.email), {
      ...record,
      email: normalizeEmail(record.email),
    })
  }

  return {
    suppressed,
    consents,
    async isSuppressed(email: string) {
      const normalized = normalizeEmail(email)
      return suppressed.some((entry) => normalizeEmail(entry.email) === normalized)
    },
    async listSuppressed() {
      return [...suppressed]
    },
    async getConsent(email: string) {
      return consents.get(normalizeEmail(email)) ?? null
    },
    async setConsent(record: ConsentRecord) {
      consents.set(normalizeEmail(record.email), {
        ...record,
        email: normalizeEmail(record.email),
      })
    },
    async addSuppression(entry: SuppressionEntry) {
      const normalized = normalizeEmail(entry.email)
      if (!suppressed.some((e) => normalizeEmail(e.email) === normalized)) {
        suppressed.push({ ...entry, email: normalized })
      }
    },
  }
}
