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
  /** HTTPS one-click unsubscribe URL (RFC 8058), optionally resolved per normalized recipient. */
  oneClickUnsubscribeUrl: string | ((email: string) => string)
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
   * Brevo had these emails in the last 30 minutes already and sent nothing now. The first try may have gone out or not:
   * Brevo doesn't say, so they are in neither of the other lists.
   */
  unconfirmed: string[]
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

const IL_PROMOTIONAL_LABEL = 'פרסומת'

const OPT_IN_REGIONS = new Set<ComplianceRegion>(['EU', 'IL'])

function normalizeEmail(email: string): string {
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
  if (!URL.canParse(link)) {
    throw new ComplianceError('one-click unsubscribe URL is not a URL', 'invalid-unsubscribe-url')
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

/** Once a provider has refused this many people and taken nobody, the fault is not with the addresses. */
const MOST_REFUSED_FIRST = 100

/**
 * Whether mail or the provider refused this one address, so that the next one can still be fine. Anything else concerns
 * everybody: no answer, too many requests, a wrong key (401), no credit (402), an account that may not send (403), or a
 * campaign without a subject. The errors of `@openprim/mail` are known by their names, since an app can have two copies of it.
 */
function isRefusedAddress(error: unknown): error is Error {
  const { name, field, retryable, status } = (error ?? {}) as { name?: unknown; field?: unknown; retryable?: unknown; status?: unknown }
  if (name === 'MailValidationError') return field === 'to'
  return name === 'MailProviderError' && retryable === false && typeof status === 'number' && status >= 400 && ![401, 402, 403].includes(status)
}

/**
 * Compliance-wrapped per-recipient send — suppression + consent gate, legal pre-check,
 * tracking-off-by-default, RFC 8058 header injection.
 *
 * Return what `mail.send()` gave you from `sendOne`, and an email that Brevo has had before is listed as unconfirmed.
 * An address that is refused stops nobody after it. An error that concerns everybody is thrown, and so is the last refusal
 * when the provider took nobody at all.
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

  // The links come first: one that an email can't carry stops the campaign before anybody has got it.
  const link = input.legal.oneClickUnsubscribeUrl
  let people: { email: string; headers: Record<string, string> }[] = []
  if (typeof link === 'string') {
    const headers = buildRfc8058Headers(link)
    people = input.recipients.map((email) => ({ email, headers }))
  } else {
    for (const rawEmail of input.recipients) {
      const person = await check(rawEmail)
      if (person) people.push({ email: person.email, headers: buildRfc8058Headers(link(person.email)) })
    }
  }

  let lastRefusal: Error | undefined
  let refusals = 0
  const tookNobody = () => sent.length + unconfirmed.length === 0
  for (const { email: rawEmail, headers } of people) {
    // Right before the email, because somebody may have unsubscribed since the campaign began.
    const person = await check(rawEmail)
    if (!person) continue
    const { email, hasTrackingConsent } = person

    const html = applyTracking(input.campaign.html, {
      campaignId: input.campaignId,
      email,
      trackingBaseUrl: input.trackingBaseUrl,
      hasTrackingConsent,
    })

    try {
      const result = await sendOne({
        email,
        subject: input.campaign.subject,
        html,
        text: input.campaign.text,
        headers: { ...headers },
      })
      if ((result as { duplicate?: unknown } | null | undefined)?.duplicate) unconfirmed.push(email)
      else sent.push(email)
    } catch (error) {
      if (!isRefusedAddress(error)) throw error
      refused.push({ email, code: 'not-accepted', reason: error.message })
      lastRefusal = error
      refusals += 1
      if (refusals === MOST_REFUSED_FIRST && tookNobody()) throw error
    }
  }
  if (lastRefusal && tookNobody()) throw lastRefusal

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
