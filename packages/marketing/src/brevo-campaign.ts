import { askBrevo, invalidAnswer, type BrevoApiCreds } from './brevo-api.js'
import { campaignListName } from './brevo-lists.js'
import { normalizeEmail } from './compliance.js'
import {
  CampaignStoppedError,
  MarketingProviderError,
  sendCampaignThroughCompliance,
  validatePreSendLegalGate,
  type Campaign,
  type ComplianceStore,
  type SendCampaignOpts,
  type SendCampaignRefusal,
  type SendCampaignResult,
} from './index.js'

type Contact = { id: number; email?: string; emailBlacklisted?: boolean; listUnsubscribed?: number[] }
type Recipients = { lists: number[]; exclusionLists: number[]; segments: number[]; excludedSegments: number[] }

/** The most that Brevo gives at once: https://developers.brevo.com/reference/get-contacts-from-list */
const PAGE = 500
/** The most that Brevo takes at once: https://github.com/getbrevo/brevo-node/blob/v1.0.1/docs/AddContactToList.md */
const ADDED_AT_ONCE = 150

/** Everybody on a list, or an error. A list that was read in part would leave people unchecked. */
async function readList(creds: BrevoApiCreds, listId: number): Promise<Contact[]> {
  const contacts = new Map<number, Contact>()
  let first: number | undefined
  for (let offset = 0; ;) {
    // The oldest come first, so a new contact who joins meanwhile is at the end and moves nobody to another page.
    const answer = await askBrevo<{ contacts?: Contact[]; count?: number }>(
      creds, 'GET', `/contacts/lists/${listId}/contacts?limit=${PAGE}&offset=${offset}&sort=asc`)
    const { contacts: page = [], count } = answer ?? {}
    if (!Array.isArray(page) || typeof count !== 'number') throw invalidAnswer()
    for (const contact of page) contacts.set(contact.id, contact)
    first ??= count
    offset += page.length
    const finished = offset >= count
    // Somebody who leaves meanwhile moves the others up, and then one of them was on no page.
    if (count < first || (finished && contacts.size < first)) throw new MarketingProviderError('brevo changed while it was read', 'brevo', true)
    if (finished) return [...contacts.values()]
    if (page.length === 0) throw invalidAnswer()
  }
}

async function readCampaign(creds: BrevoApiCreds, path: string) {
  const answer = await askBrevo<{ status?: string; splitRule?: number; recipients?: Partial<Recipients> }>(creds, 'GET', path)
  if (!answer?.recipients) throw invalidAnswer()
  const { lists = [], exclusionLists = [], segments = [], excludedSegments = [] } = answer.recipients
  return { status: answer.status, splitRule: answer.splitRule, recipients: { lists, exclusionLists, segments, excludedSegments } }
}

/** Puts people on a list, and returns the IDs and addresses of those whom Brevo didn't add. */
async function addToList(creds: BrevoApiCreds, listId: number, people: Contact[]): Promise<Set<unknown>> {
  const failed = new Set<unknown>()
  for (let start = 0; start < people.length; start += ADDED_AT_ONCE) {
    const ids = people.slice(start, start + ADDED_AT_ONCE).map(({ id }) => id)
    // The documentation has `failure` in `contacts`, and in one of its examples next to it.
    const answer = await askBrevo<{ contacts?: { failure?: unknown[] }; failure?: unknown[] }>(creds, 'POST', `/contacts/lists/${listId}/contacts/add`, { ids })
    for (const who of answer?.contacts?.failure ?? answer?.failure ?? []) failed.add(typeof who === 'string' ? normalizeEmail(who) : who)
  }
  return failed
}

/**
 * Checks everybody on the lists of a campaign, limits the campaign to the people who may get it, and starts it.
 *
 * Brevo sends to whole lists, so these people go on a new list, and the campaign goes to that one alone. Somebody who joins one
 * of the old lists after the check is not on it. When anything goes wrong before the start, a draft gets its lists back.
 * `sent` are the people whom Brevo was given. It leaves out those in segments that the campaign excludes, without naming them.
 */
export async function startCheckedCampaign(
  creds: BrevoApiCreds & { complianceStore: ComplianceStore },
  campaignId: string,
  opts: SendCampaignOpts,
  start: (path: string) => Promise<unknown>,
): Promise<SendCampaignResult> {
  if (opts.only) throw new MarketingProviderError('brevo sends a campaign to whole lists', 'brevo')
  validatePreSendLegalGate(opts.legal)

  const path = `/emailCampaigns/${encodeURIComponent(campaignId)}`
  const { status, splitRule, recipients } = await readCampaign(creds, path)
  if (status === 'sent' || status === 'in_process') throw new MarketingProviderError('brevo has sent this campaign already', 'brevo')
  if (recipients.segments.length > 0) throw new MarketingProviderError('brevo campaign goes to a segment, and nobody can check its people', 'brevo')

  const leftOut = new Set<number>()
  for (const listId of recipients.exclusionLists) for (const { id } of await readList(creds, listId)) leftOut.add(id)
  const people = new Map<string, Contact>()
  for (const listId of recipients.lists) {
    for (const contact of await readList(creds, listId)) {
      if (contact.email && !leftOut.has(contact.id)) people.set(normalizeEmail(contact.email), contact)
    }
  }

  const refused: SendCampaignRefusal[] = []
  for (const [email, { emailBlacklisted, listUnsubscribed = [] }] of people) {
    // On a new list, Brevo would not know that somebody has unsubscribed from the old one.
    if (!emailBlacklisted && !listUnsubscribed.some((listId) => recipients.lists.includes(listId))) continue
    refused.push({ email, code: 'suppressed', reason: 'recipient has unsubscribed or is blocked at Brevo' })
    people.delete(email)
  }

  const campaign: Campaign = { id: campaignId, name: campaignId, subject: 'campaign', html: '<p>campaign</p>', listIds: [], region: opts.legal.region }
  const checked = await sendCampaignThroughCompliance(
    creds.complianceStore,
    { campaignId, campaign, legal: opts.legal, recipients: [...people.keys()], trackingBaseUrl: opts.trackingBaseUrl },
    async () => undefined, // Brevo sends the emails.
  ).catch((error: unknown) => {
    // Nothing has been sent yet, whatever the check had got to.
    throw error instanceof CampaignStoppedError ? error.cause : error
  })
  for (const refusal of checked.refused) refused.push(refusal) // one by one, since there can be more than a call takes
  if (checked.sent.length === 0) return { sent: [], refused, unconfirmed: [] }

  const goesTo = (listIds: number[]) => ({
    recipients: {
      listIds,
      ...(recipients.exclusionLists.length > 0 && { exclusionListIds: recipients.exclusionLists }),
      ...(recipients.excludedSegments.length > 0 && { exclusionSegmentIds: recipients.excludedSegments }),
    },
    ...(splitRule !== undefined && { splitRule }), // Brevo wants it with the recipients of an A/B test.
  })
  const folderId = (await askBrevo<{ folderId?: number }>(creds, 'GET', `/contacts/lists/${recipients.lists[0]}`))?.folderId
  const listId = (await askBrevo<{ id?: number }>(creds, 'POST', '/contacts/lists', { name: `Campaign ${campaignId}, people with consent`, folderId }))?.id
  if (typeof listId !== 'number') throw invalidAnswer()

  /**
   * Gives a draft its lists back and deletes the new one. Another call can have changed or started the campaign meanwhile. It
   * then stays as it is, because with its old lists it would go to people whom nobody has checked.
   */
  const undo = async () => {
    const now = await readCampaign(creds, path)
    if (now.recipients.lists.includes(listId)) {
      if (now.status !== 'draft') return
      await askBrevo(creds, 'PUT', path, goesTo(recipients.lists))
    }
    await askBrevo(creds, 'DELETE', `/contacts/lists/${listId}`)
  }

  let started = false
  try {
    // Its name says that it is ours, and that takes the ID.
    await askBrevo(creds, 'PUT', `/contacts/lists/${listId}`, { name: await campaignListName(campaignId, listId) })
    const failed = await addToList(creds, listId, checked.sent.map((email) => people.get(email)!))
    const sent: string[] = []
    for (const email of checked.sent) {
      if (!failed.has(email) && !failed.has(people.get(email)!.id)) sent.push(email)
      else refused.push({ email, code: 'not-accepted', reason: 'brevo did not add this contact to the list of the campaign' })
    }
    if (sent.length === 0) throw new MarketingProviderError('brevo added nobody to the list of the campaign', 'brevo')

    await askBrevo(creds, 'PUT', path, goesTo([listId]))
    const now = (await readCampaign(creds, path)).recipients
    if (now.lists.length !== 1 || now.lists[0] !== listId || now.segments.length > 0 ||
      recipients.excludedSegments.some((id) => !now.excludedSegments.includes(id))) {
      throw new MarketingProviderError('brevo did not limit the campaign to the people with consent', 'brevo')
    }
    started = true
    await start(path)
    return { sent, refused, unconfirmed: [] }
  } catch (error) {
    const status = ((error as MarketingProviderError).cause as { status?: number } | undefined)?.status ?? 0
    // Without a clear no from Brevo the campaign may be on its way, and it needs its list.
    if (!started || (status >= 400 && status < 500)) await undo().catch(() => undefined) // The first error is the one that matters.
    throw error
  }
}
