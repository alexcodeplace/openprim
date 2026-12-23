import { askBrevo, invalidAnswer, type BrevoApiCreds } from './brevo-api.js'
import { MarketingProviderError } from './index.js'

/**
 * The name of the list that a campaign gets. The mark at its end is made from the ID of the list, so it fits this list alone:
 * not one that somebody has given such a name, and not a copy. Somebody who renames the list takes it over.
 */
export async function campaignListName(campaignId: string, listId: number): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`openprim: list ${listId} of campaign ${campaignId}`))
  const mark = Array.from(new Uint8Array(digest).subarray(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `Campaign ${campaignId}, people with consent (${mark})`
}

/** Everything behind a paged address, or an error. One that is missed would count as not there. */
async function readAll<T extends { id: number }>(creds: BrevoApiCreds, path: string, field: string): Promise<T[]> {
  const limit = 50
  const entries = new Map<number, T>()
  let total: number | undefined
  for (let offset = 0; ;) {
    const answer = await askBrevo<Record<string, unknown>>(creds, 'GET', `${path}${path.includes('?') ? '&' : '?'}limit=${limit}&offset=${offset}&sort=asc`)
    if (!answer) throw invalidAnswer()
    const page = (answer[field] ?? []) as T[]
    const count = answer.count ?? (page.length === 0 ? 0 : undefined)
    if (!Array.isArray(page) || typeof count !== 'number') throw invalidAnswer()
    for (const entry of page) entries.set(entry.id, entry)
    total ??= count
    offset += page.length
    const finished = offset >= count
    if (count !== total || (finished ? entries.size !== count : page.length === 0)) {
      throw new MarketingProviderError('brevo changed while it was read', 'brevo', true)
    }
    if (finished) return [...entries.values()]
  }
}

type SentTo = { lists?: number[]; exclusionLists?: number[] }

/** The campaigns that are not sent, and the lists that they go to or leave out. A status that is not known here counts as not sent. */
async function stillNeeded(creds: BrevoApiCreds): Promise<{ campaigns: Set<string>; lists: Set<number> }> {
  const campaigns = new Set<string>()
  const lists = new Set<number>()
  const need = (...groups: (number[] | undefined)[]) => { for (const id of groups.flat()) if (id !== undefined) lists.add(id) }

  for (const path of ['/emailCampaigns?excludeHtmlContent=true', '/smsCampaigns']) {
    for (const { id, status, recipients } of await readAll<{ id: number; status?: string; recipients?: SentTo }>(creds, path, 'campaigns')) {
      if (status === 'sent') continue
      if (!recipients) throw invalidAnswer()
      need(recipients.lists, recipients.exclusionLists)
      if (path.startsWith('/email')) campaigns.add(String(id))
    }
  }
  for (const { id, campaignStatus } of await readAll<{ id: number; campaignStatus?: string }>(creds, '/whatsappCampaigns', 'campaigns')) {
    if (campaignStatus === 'sent') continue
    const campaign = await askBrevo<{ recipients?: { includedLists?: number[]; excludedLists?: number[] } }>(creds, 'GET', `/whatsappCampaigns/${id}`)
    if (!campaign?.recipients) throw invalidAnswer()
    need(campaign.recipients.includedLists, campaign.recipients.excludedLists)
  }
  return { campaigns, lists }
}

export type DeletedCampaignLists = {
  deleted: string[]
  /** Lists that `sendCampaign` made and that a campaign still needs. */
  kept: string[]
}

export async function deleteFinishedCampaignLists(creds: BrevoApiCreds): Promise<DeletedCampaignLists> {
  const result: DeletedCampaignLists = { deleted: [], kept: [] }
  // The lists come first: one that is made while the campaigns are read is not among them.
  const own: { id: number; campaignId: string }[] = []
  for (const { id, name } of await readAll<{ id: number; name: string }>(creds, '/contacts/lists', 'lists')) {
    const campaignId = /^Campaign (.+), people with consent \([0-9a-f]{16}\)$/.exec(name)?.[1]
    if (campaignId !== undefined && name === (await campaignListName(campaignId, id))) own.push({ id, campaignId })
  }
  if (own.length === 0) return result

  const needed = await stillNeeded(creds)
  for (const { id, campaignId } of own) {
    let keep = needed.campaigns.has(campaignId) || needed.lists.has(id)
    if (!keep) {
      try {
        await askBrevo(creds, 'DELETE', `/contacts/lists/${id}`)
      } catch (error) {
        const { status } = ((error as MarketingProviderError).cause ?? {}) as { status?: number }
        if (status !== 404 && status !== 400) throw error
        keep = status === 400
      }
    }
    result[keep ? 'kept' : 'deleted'].push(String(id))
  }
  return result
}
