import { askBrevo, brevoFetch, parseBrevoError, type BrevoApiCreds } from './brevo-api.js'
import { startCheckedCampaign } from './brevo-campaign.js'
import { deleteFinishedCampaignLists, type DeletedCampaignLists } from './brevo-lists.js'
import {
  MarketingProviderError,
  registerMarketingAdapter,
  UnsupportedOperation,
  type Campaign,
  type CampaignStats,
  type ComplianceStore,
  type MarketingAdapter,
  type MarketingContact,
  type MarketingList,
  type SendCampaignOpts,
  type SendCampaignResult,
  type SuppressionEntry,
} from './index.js'

export type { BrevoApiCreds } from './brevo-api.js'
export type { DeletedCampaignLists } from './brevo-lists.js'

// Maps Brevo's structured blocked-contact reason.code to our SuppressionEntry reason.
// Keyed on reason.code only — Brevo marks reason.message "not safe for comparison".
function mapBrevoSuppressionReason(code?: string): SuppressionEntry['reason'] {
  const c = code?.toLowerCase() ?? ''
  if (c.includes('bounce')) return 'bounce'
  if (c.includes('spam') || c.includes('complaint')) return 'complaint'
  if (c.includes('unsubscrib')) return 'unsubscribe'
  return 'manual'
}

export type BrevoCreds = BrevoApiCreds & {
  senderEmail: string
  senderName?: string
  complianceStore: ComplianceStore
}

export type BrevoDoubleOptInContactOpts = {
  listId: number
  templateId: number
  redirectionUrl: string
}

export type BrevoUpsertContactOpts = {
  updateEnabled?: boolean
}

export type BrevoAdapter = Omit<MarketingAdapter, 'upsertContact'> & {
  upsertContact(
    contact: MarketingContact,
    listId?: string,
    opts?: BrevoUpsertContactOpts,
  ): Promise<void>
  createSegment(def: { name: string; listId: number }): Promise<{ id: number; name: string }>
  /** Checks consent now, and not again when Brevo sends. */
  scheduleCampaign(campaignId: string | number, scheduledAt: string, opts: SendCampaignOpts): Promise<SendCampaignResult>
  /**
   * Deletes the lists that `sendCampaign` and `scheduleCampaign` made for campaigns that have been sent or are gone. A list that
   * a campaign still needs stays, and so does one that somebody has renamed. When Brevo can't be read to the end, all stay.
   */
  deleteFinishedCampaignLists(): Promise<DeletedCampaignLists>
  /** Always refused, see `unsupported.automation`. */
  createAutomation(def?: unknown): Promise<never>
}

/** What starts an automation: https://developers.brevo.com/reference/create-workflow */
const NO_AUTOMATION =
  'brevo starts an automation on a list for everybody who joins it, with or without consent. ' +
  'Make it in Brevo with a custom event as the trigger, and send the event for people who may get it'

export async function createBrevoDoubleOptInContact(
  creds: BrevoApiCreds,
  contact: MarketingContact,
  opts: BrevoDoubleOptInContactOpts,
): Promise<void> {
  const response = await brevoFetch(creds, '/contacts/doubleOptinConfirmation', {
    method: 'POST',
    body: JSON.stringify({
      email: contact.email,
      attributes: contact.attributes,
      includeListIds: [opts.listId],
      templateId: opts.templateId,
      redirectionUrl: opts.redirectionUrl,
    }),
  })
  if (!response.ok) throw await parseBrevoError(response)
}

export function makeBrevoAdapter(creds: BrevoCreds): BrevoAdapter {
  const adapter = {
    name: 'brevo',
    supports: {
      segments: true,
      scheduling: true,
      automation: false,
    } as const,
    unsupported: { automation: NO_AUTOMATION },

    async upsertContact(
      contact: MarketingContact,
      listId?: string,
      opts?: BrevoUpsertContactOpts,
    ): Promise<void> {
      const body: Record<string, unknown> = {
        email: contact.email,
        attributes: contact.attributes,
        updateEnabled: opts?.updateEnabled ?? true,
      }
      if (listId) {
        body.listIds = [Number.parseInt(listId, 10)]
      }

      const response = await brevoFetch(creds, '/contacts', {
        method: 'POST',
        body: JSON.stringify(body),
      })
      if (!response.ok) throw await parseBrevoError(response)
    },

    async removeContact(email: string): Promise<void> {
      const response = await brevoFetch(creds, `/contacts/${encodeURIComponent(email)}`, {
        method: 'DELETE',
      })
      if (!response.ok && response.status !== 404) throw await parseBrevoError(response)
    },

    async tagContact(email: string, tag: string): Promise<void> {
      const response = await brevoFetch(creds, `/contacts/${encodeURIComponent(email)}`, {
        method: 'PUT',
        body: JSON.stringify({ attributes: { TAG: tag } }),
      })
      if (!response.ok) throw await parseBrevoError(response)
    },

    async createList(name: string): Promise<MarketingList> {
      const response = await brevoFetch(creds, '/contacts/lists', {
        method: 'POST',
        body: JSON.stringify({ name, folderId: 1 }),
      })
      if (!response.ok) throw await parseBrevoError(response)
      const payload = (await response.json()) as { id: number }
      return { id: String(payload.id), name }
    },

    async lists(): Promise<MarketingList[]> {
      const response = await brevoFetch(creds, '/contacts/lists?limit=50', { method: 'GET' })
      if (!response.ok) throw await parseBrevoError(response)
      const payload = (await response.json()) as { lists?: Array<{ id: number; name: string }> }
      return (payload.lists ?? []).map((list) => ({ id: String(list.id), name: list.name }))
    },

    async createCampaign(campaign: Omit<Campaign, 'id'>): Promise<Campaign> {
      const response = await brevoFetch(creds, '/emailCampaigns', {
        method: 'POST',
        body: JSON.stringify({
          name: campaign.name,
          subject: campaign.subject,
          htmlContent: campaign.html,
          textContent: campaign.text,
          recipients: { listIds: campaign.listIds.map((id) => Number.parseInt(id, 10)) },
          sender: { email: creds.senderEmail, name: creds.senderName },
        }),
      })
      if (!response.ok) throw await parseBrevoError(response)
      const payload = (await response.json()) as { id: number }
      return { ...campaign, id: String(payload.id) }
    },

    async sendCampaign(campaignId: string, opts: SendCampaignOpts): Promise<SendCampaignResult> {
      return startCheckedCampaign(creds, campaignId, opts, (path) => askBrevo(creds, 'POST', `${path}/sendNow`))
    },

    async campaignStats(campaignId: string): Promise<CampaignStats> {
      // Brevo has no /emailCampaigns/{id}/statistics subpath; stats come from the
      // base campaign GET under nested statistics.globalStats (verified vs Brevo OpenAPI).
      const response = await brevoFetch(
        creds,
        `/emailCampaigns/${encodeURIComponent(campaignId)}?statistics=globalStats&excludeHtmlContent=true`,
        { method: 'GET' },
      )
      if (!response.ok) throw await parseBrevoError(response)
      const payload = (await response.json()) as {
        statistics?: {
          globalStats?: {
            uniqueViews?: number
            uniqueClicks?: number
            hardBounces?: number
            unsubscriptions?: number
          }
        }
      }
      const stats = payload.statistics?.globalStats
      return {
        opens: stats?.uniqueViews ?? 0,
        clicks: stats?.uniqueClicks ?? 0,
        bounces: stats?.hardBounces ?? 0,
        unsubs: stats?.unsubscriptions ?? 0,
      }
    },

    async syncSuppression(): Promise<SuppressionEntry[]> {
      // limit=50 is a single page; full pagination is deferred/out-of-scope (plan Task 4).
      const response = await brevoFetch(creds, '/smtp/blockedContacts?limit=50', {
        method: 'GET',
      })
      if (!response.ok) throw await parseBrevoError(response)
      const payload = (await response.json()) as {
        contacts?: Array<{
          email: string
          blockedAt?: string
          reason?: { code?: string; message?: string }
        }>
      }
      return (payload.contacts ?? []).map((entry) => ({
        email: entry.email,
        reason: mapBrevoSuppressionReason(entry.reason?.code),
        suppressedAt: entry.blockedAt ?? '',
      }))
    },

    async createSegment(def: { name: string; listId: number }) {
      const response = await brevoFetch(creds, '/contacts/segments', {
        method: 'POST',
        body: JSON.stringify({ segmentName: def.name, listIds: [def.listId] }),
      })
      if (!response.ok) throw await parseBrevoError(response)
      const payload = (await response.json()) as { id: number }
      return { id: payload.id, name: def.name }
    },

    async scheduleCampaign(campaignId: string | number, scheduledAt: string, opts: SendCampaignOpts): Promise<SendCampaignResult> {
      if (!opts?.legal) throw new MarketingProviderError('brevo needs opts.legal to schedule a campaign, because it checks who may get it', 'brevo')
      return startCheckedCampaign(creds, String(campaignId), opts, (path) => askBrevo(creds, 'PUT', path, { scheduledAt }))
    },

    deleteFinishedCampaignLists: () => deleteFinishedCampaignLists(creds),

    async createAutomation() {
      throw new UnsupportedOperation('automation', NO_AUTOMATION)
    },
  }

  return adapter
}

registerMarketingAdapter('brevo', (creds) => makeBrevoAdapter(creds as BrevoCreds))
