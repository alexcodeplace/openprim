import { sha256 } from '@openprim/util/crypto'
import { askBrevo, invalidAnswer, type BrevoApiCreds } from './brevo-api.js'
import { MarketingProviderError } from './index.js'

/**
 * The name of the list that a campaign gets, with the lists that its people come from. The mark at its end is made from the ID of
 * the list, so it fits this list alone, and not a copy. Somebody who renames the list takes it over. The mark is no secret, so
 * `createList` refuses such names, see `isKeptName`.
 */
export async function campaignListName(campaignId: string, listId: number, from: number[]): Promise<string> {
  const lists = from.join(', ')
  const mark = (await sha256(`openprim: list ${listId} of campaign ${campaignId} from ${lists}`)).slice(0, 16)
  return `Campaign ${campaignId}, people with consent from ${from.length === 1 ? 'list' : 'lists'} ${lists} (${mark})`
}

/**
 * Whether a name looks like one from `campaignListName`, with any mark. A list with such a name stands for the lists that it names,
 * and an app can pass names from its users to `createList`, who must not reach other people's lists.
 */
export function isKeptName(name: string): boolean {
  return /people\s+with\s+consent\s+from\s+lists?\s+\d/i.test(name)
}

/** What `campaignListName` has put into the name of this list, or undefined when it is not one of ours. */
export async function readCampaignListName(name: string, listId: number): Promise<{ campaignId: string; from: number[] } | undefined> {
  const [, campaignId, lists] = /^Campaign (.+), people with consent from lists? (\d+(?:, \d+)*) \([0-9a-f]{16}\)$/.exec(name) ?? []
  if (campaignId === undefined || lists === undefined) return undefined
  const from = lists.split(', ').map(Number)
  return name === (await campaignListName(campaignId, listId, from)) ? { campaignId, from } : undefined
}

/**
 * Everything behind a paged address, or an error. The oldest come first, so what is new meanwhile comes at the end. When something
 * goes, the others move up, and one of them was on no page. With `unchanged`, something new is an error too: it could hide that.
 */
export async function readAll<T extends object>(
  creds: BrevoApiCreds, path: string, field: string, { limit = 50, unchanged = false }: { limit?: number; unchanged?: boolean } = {},
): Promise<T[]> {
  const entries: T[] = []
  for (let before: number | undefined; ;) {
    const answer = await askBrevo<Record<string, unknown>>(
      creds, 'GET', `${path}${path.includes('?') ? '&' : '?'}limit=${limit}&offset=${entries.length}&sort=asc`)
    if (!answer) throw invalidAnswer()
    const page = (answer[field] ?? []) as T[]
    const count = answer.count ?? (page.length === 0 ? 0 : undefined)
    if (!Array.isArray(page) || typeof count !== 'number') throw invalidAnswer()
    entries.push(...page)
    before ??= count
    const finished = entries.length >= count
    if (count < before || (!finished && page.length === 0) ||
      (unchanged && (count !== before || (finished && new Set(entries.map((entry) => (entry as { id?: number }).id)).size !== count)))) {
      throw new MarketingProviderError('brevo changed while it was read', 'brevo', true)
    }
    if (finished) return entries
    before = count
  }
}

type SentTo = { lists?: number[]; exclusionLists?: number[] }

/** The campaigns that are not sent, and the lists that they go to or leave out. A status that is not known here counts as not sent. */
async function stillNeeded(creds: BrevoApiCreds): Promise<{ campaigns: Set<string>; lists: Set<number> }> {
  const campaigns = new Set<string>()
  const lists = new Set<number>()
  const need = (...groups: (number[] | undefined)[]) => { for (const id of groups.flat()) if (id !== undefined) lists.add(id) }

  for (const path of ['/emailCampaigns?excludeHtmlContent=true', '/smsCampaigns']) {
    for (const { id, status, recipients } of await readAll<{ id: number; status?: string; recipients?: SentTo }>(creds, path, 'campaigns', { unchanged: true })) {
      if (status === 'sent') continue
      if (!recipients) throw invalidAnswer()
      need(recipients.lists, recipients.exclusionLists)
      if (path.startsWith('/email')) campaigns.add(String(id))
    }
  }
  for (const { id, campaignStatus } of await readAll<{ id: number; campaignStatus?: string }>(creds, '/whatsappCampaigns', 'campaigns', { unchanged: true })) {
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
    const ours = await readCampaignListName(name, id)
    if (ours) own.push({ id, campaignId: ours.campaignId })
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
