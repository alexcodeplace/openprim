import { askBrevo, invalidAnswer, type BrevoApiCreds } from './brevo-api.js'
import { campaignListName, readAll, readCampaignListName } from './brevo-lists.js'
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

type Contact = { id: number; email?: string; emailBlacklisted?: boolean; listUnsubscribed?: number[] | null }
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

/** The lists that a campaign was given. For one that an earlier call has made, these are the lists that its people came from. */
async function readOriginalLists(creds: BrevoApiCreds, lists: number[]): Promise<{ from: number[]; folderId: number | undefined }> {
  const from = new Set<number>()
  let folderId: number | undefined
  for (const id of lists) {
    const list = await askBrevo<{ name?: string; folderId?: number }>(creds, 'GET', `/contacts/lists/${id}`)
    if (typeof list?.name !== 'string') throw invalidAnswer()
    folderId ??= list.folderId
    for (const original of (await readCampaignListName(list.name, id))?.from ?? [id]) from.add(original)
  }
  return { from: [...from], folderId }
}

/**
 * The lists that count as these ones when somebody has unsubscribed: they themselves, and the ones that earlier campaigns to them
 * got. Brevo can have on record that somebody has unsubscribed from the list of such a campaign, and from no other.
 */
async function sameForUnsubscribing(creds: BrevoApiCreds, lists: Set<number>, people: Contact[]): Promise<Set<number>> {
  if (people.every(({ listUnsubscribed }) => (listUnsubscribed ?? []).every((id) => lists.has(id)))) return lists
  const same = new Set(lists)
  for (const { id, name } of await readAll<{ id: number; name: string }>(creds, '/contacts/lists', 'lists')) {
    if ((await readCampaignListName(name, id))?.from.some((original) => lists.has(original))) same.add(id)
  }
  return same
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

/** The states of a campaign: https://developers.brevo.com/reference/get-email-campaigns. In these ones it has gone out, or may have. */
const OUT = new Set<unknown>(['sent', 'in_process', 'archive'])
/** And in these ones it doesn't go out by itself. */
const AT_REST = new Set<unknown>(['draft', 'suspended', 'cancelled'])

/**
 * Checks everybody on the lists of a campaign, limits the campaign to the people who may get it, and starts it.
 *
 * Brevo sends to whole lists, so these people go on a new list, and the campaign goes to that one alone. Somebody who joins one
 * of the old lists after the check is not on it. The name of the new list says where its people came from, and the next call for
 * this campaign checks everybody there again.
 *
 * The campaign is changed only when the new list is complete, and it never gets its old lists back. So two calls at once can't
 * send it to somebody whom nobody has checked: whatever list it goes to when it starts, one of the calls has filled that list.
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
  if (OUT.has(status)) throw new MarketingProviderError(`brevo has ${status === 'archive' ? 'archived' : 'sent'} this campaign already`, 'brevo')
  if (recipients.segments.length > 0) throw new MarketingProviderError('brevo campaign goes to a segment, and nobody can check its people', 'brevo')

  const { from, folderId } = await readOriginalLists(creds, recipients.lists)
  const leftOut = new Set<number>()
  for (const listId of recipients.exclusionLists) for (const { id } of await readList(creds, listId)) leftOut.add(id)
  const people = new Map<string, Contact>()
  for (const listId of from) {
    for (const contact of await readList(creds, listId)) {
      if (contact.email && !leftOut.has(contact.id)) people.set(normalizeEmail(contact.email), contact)
    }
  }

  const refused: SendCampaignRefusal[] = []
  const theirLists = await sameForUnsubscribing(creds, new Set([...from, ...recipients.lists]), [...people.values()])
  for (const [email, { emailBlacklisted, listUnsubscribed }] of people) {
    // On a new list, Brevo would not know that somebody has unsubscribed from the old one.
    if (!emailBlacklisted && !listUnsubscribed?.some((listId) => theirLists.has(listId))) continue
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
  if (checked.sent.length === 0) {
    // One that is scheduled would still go out, to the people of another check. That can have happened since this one began.
    const { status: now } = await readCampaign(creds, path)
    if (!AT_REST.has(now) && !OUT.has(now)) await askBrevo(creds, 'PUT', `${path}/status`, { status: 'suspended' })
    return { sent: [], refused, unconfirmed: [] }
  }

  const listId = (await askBrevo<{ id?: number }>(creds, 'POST', '/contacts/lists', { name: `Campaign ${campaignId}, people with consent`, folderId }))?.id
  if (typeof listId !== 'number') throw invalidAnswer()

  try {
    // The name takes the ID. Brevo doesn't say how long it can be, and a part of it would not say where the people came from.
    const name = await campaignListName(campaignId, listId, from)
    await askBrevo(creds, 'PUT', `/contacts/lists/${listId}`, { name })
    if ((await askBrevo<{ name?: string }>(creds, 'GET', `/contacts/lists/${listId}`))?.name !== name) {
      throw new MarketingProviderError('brevo did not keep the name of the new list', 'brevo')
    }
    const failed = await addToList(creds, listId, checked.sent.map((email) => people.get(email)!))
    const sent: string[] = []
    for (const email of checked.sent) {
      if (!failed.has(email) && !failed.has(people.get(email)!.id)) sent.push(email)
      else refused.push({ email, code: 'not-accepted', reason: 'brevo did not add this contact to the list of the campaign' })
    }
    if (sent.length === 0) throw new MarketingProviderError('brevo added nobody to the list of the campaign', 'brevo')

    await askBrevo(creds, 'PUT', path, {
      recipients: {
        listIds: [listId],
        ...(recipients.exclusionLists.length > 0 && { exclusionListIds: recipients.exclusionLists }),
        ...(recipients.excludedSegments.length > 0 && { exclusionSegmentIds: recipients.excludedSegments }),
      },
      ...(splitRule !== undefined && { splitRule }), // Brevo wants it with the recipients of an A/B test.
    })
    const now = (await readCampaign(creds, path)).recipients
    if (now.lists.length !== 1 || now.lists[0] !== listId || now.segments.length > 0 ||
      recipients.excludedSegments.some((id) => !now.excludedSegments.includes(id))) {
      throw new MarketingProviderError('brevo did not limit the campaign to the people with consent', 'brevo')
    }
    await start(path)
    return { sent, refused, unconfirmed: [] }
  } catch (error) {
    try {
      // A campaign that goes to the new list by now needs it, whether it has been started or not.
      if (!(await readCampaign(creds, path)).recipients.lists.includes(listId)) await askBrevo(creds, 'DELETE', `/contacts/lists/${listId}`)
    } catch { /* The first error is the one that matters. */ }
    throw error
  }
}
