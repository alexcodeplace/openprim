// Campaigns against a small Brevo that keeps lists and works out who gets the email, as its documentation describes it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brevo as brevoMarketing } from './brevo.js'
import { campaignListName } from './brevo-lists.js'
import { createMemoryComplianceStore, type CampaignLegalContext } from './compliance.js'
import type { SendCampaignOpts } from './index.js'
import { scheduleCampaign } from './scheduling.js'

const legal: CampaignLegalContext = {
  region: 'EU',
  oneClickUnsubscribeUrl: 'https://example.com/u',
  legal: { spf: true, dkim: true, dmarc: true, physicalPostalAddress: '1 Example Street', advertisingLabel: 'Advertisement' },
}
const opts: SendCampaignOpts = { legal, trackingBaseUrl: 'https://example.com/t' }
const json = (body: unknown, status = 200, headers = {}) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

type Contact = { id: number; email?: string; emailBlacklisted?: boolean; listUnsubscribed?: number[] | null }
type Recipients = { listIds: number[]; exclusionListIds?: number[]; segmentIds?: number[] }
type Call = { method: string; path: string; body: any }

function fakeBrevo(lists: Record<number, Contact[]>, recipients: Recipients = { listIds: [1] }, { status = 'draft', answer }: { status?: string; answer?: (call: Call) => Response | undefined | void | Promise<Response | undefined | void> } = {}) {
  const calls: Call[] = []
  const got: string[] = []
  const names: Record<number, string> = {}
  const campaign = { status, recipients, scheduledAt: undefined as string | undefined }
  const deliver = () => {
    const { listIds, exclusionListIds = [] } = campaign.recipients
    const not = new Set(exclusionListIds.flatMap((id) => lists[id]!.map((contact) => contact.id)))
    const people = new Map(listIds.flatMap((id) => lists[id] ?? []).map((contact) => [contact.id, contact]))
    for (const { id, email, emailBlacklisted } of people.values()) if (email && !emailBlacklisted && !not.has(id)) got.push(email)
    campaign.status = 'sent'
  }
  const fetchImpl = (async (url, init) => {
    const { pathname, searchParams } = new URL(String(url))
    const call = { method: init!.method!, path: pathname.replace('/v3', ''), body: init!.body ? JSON.parse(String(init!.body)) : undefined }
    calls.push(call)
    const special = await answer?.(call)
    if (special) return special
    const [, area, id, part, more] = /^\/(emailCampaigns|contacts\/lists)(?:\/(\d+))?(?:\/(\w+))?(?:\/(\w+))?$/.exec(call.path)!
    if (area === 'emailCampaigns') {
      if (call.method !== 'GET' && campaign.status === 'sent') return json({ code: 'campaign_sent' }, 400)
      if (part === 'sendNow') { deliver(); return json(undefined, 204) }
      if (part === 'status') { campaign.status = call.body.status; return json(undefined, 204) }
      if (call.method === 'PUT') {
        if (call.body.recipients) campaign.recipients = call.body.recipients
        if (call.body.scheduledAt) Object.assign(campaign, { status: 'queued', scheduledAt: call.body.scheduledAt })
        return json(undefined, 204)
      }
      const { listIds, exclusionListIds = [], segmentIds = [] } = campaign.recipients
      return json({ id: 7, status: campaign.status, recipients: { lists: listIds, exclusionLists: exclusionListIds, segments: segmentIds } })
    }
    if (call.method === 'POST' && !id) {
      const made = Math.max(...Object.keys(lists).map(Number)) + 100
      lists[made] = []
      names[made] = call.body.name
      return json({ id: made }, 201)
    }
    const name = (listId: number) => names[listId] ?? 'News'
    if (!id) return json({ lists: Object.keys(lists).map((key) => ({ id: Number(key), name: name(Number(key)) })), count: Object.keys(lists).length })
    const list = lists[Number(id)]
    if (!list) return json({ code: 'document_not_found' }, 404)
    if (more === 'add') {
      const everybody = Object.values(lists).flat()
      list.push(...(call.body.ids as number[]).map((wanted) => everybody.find((contact) => contact.id === wanted)!))
      return json({ contacts: { success: call.body.ids, failure: [] } }, 201)
    }
    if (call.method === 'DELETE') { delete lists[Number(id)]; return json(undefined, 204) }
    if (call.method === 'PUT') { names[Number(id)] = call.body.name; return json(undefined, 204) }
    if (part !== 'contacts') return json({ id: Number(id), name: name(Number(id)), folderId: 5 })
    const offset = Number(searchParams.get('offset')), limit = Number(searchParams.get('limit'))
    expect([limit <= 500, searchParams.get('sort')]).toEqual([true, 'asc'])
    return json({ contacts: list.slice(offset, offset + limit), count: list.length })
  }) as typeof fetch
  return { fetchImpl, calls, got, campaign, lists, names, paths: () => calls.map(({ method, path }) => `${method} ${path}`) }
}

const person = (id: number, more: Partial<Contact> = {}): Contact => ({ id, email: `p${id}@example.com`, ...more })
const crowd = (count: number) => Array.from({ length: count }, (_, n) => person(n + 1))
const withConsent = (ids: number[]) => createMemoryComplianceStore({
  consents: ids.map((id) => ({ email: `p${id}@example.com`, doubleOptInConfirmed: true, trackingConsent: false })),
})
const adapterFor = (fetchImpl: typeof fetch, ids: number[]) => brevoMarketing({ apiKey: 'key', fetch: fetchImpl, senderEmail: 'news@example.com', complianceStore: withConsent(ids) })
const emails = (ids: number[]) => ids.map((id) => `p${id}@example.com`)

describe('only people with consent get a campaign', () => {
  it('from lists of any length', async () => {
    const brevo = fakeBrevo({ 1: crowd(1234), 2: [person(5), person(2000), person(2001)] }, { listIds: [1, 2] })
    const allowed = [...crowd(1234).map(({ id }) => id).filter((id) => id % 3 !== 0), 2001]
    const result = await adapterFor(brevo.fetchImpl, allowed).sendCampaign('7', opts)
    expect(brevo.got).toEqual(emails(allowed))
    expect(result.sent).toEqual(emails(allowed))
    expect(result.refused).toHaveLength(1236 - allowed.length)
    expect(result.refused[0]).toEqual(expect.objectContaining({ email: 'p3@example.com', code: 'unconfirmed-consent' }))
    expect(result.unconfirmed).toEqual([])
  })

  it('and not somebody who joins the list after it was read', async () => {
    const brevo = fakeBrevo({ 1: crowd(3) }, { listIds: [1] }, { answer: ({ path }) => { if (path.endsWith('/add')) brevo.lists[1]!.push(person(99)) } })
    await adapterFor(brevo.fetchImpl, [1, 2, 3]).sendCampaign('7', opts)
    expect(brevo.got).toEqual(emails([1, 2, 3]))
  })

  it('and not somebody who has unsubscribed at Brevo, from everything or from one of the lists', async () => {
    const brevo = fakeBrevo({ 1: [person(1, { listUnsubscribed: null }), person(2, { emailBlacklisted: true }), person(3, { listUnsubscribed: [1] }), person(4, { listUnsubscribed: [8] }), { id: 5 }] })
    const result = await adapterFor(brevo.fetchImpl, [1, 2, 3, 4]).sendCampaign('7', opts)
    expect(brevo.got).toEqual(emails([1, 4]))
    expect(result.sent).toEqual(emails([1, 4]))
    expect(result.refused).toEqual(emails([2, 3]).map((email) => ({ email, code: 'suppressed', reason: 'recipient has unsubscribed or is blocked at Brevo' })))
  })

  it('and not somebody on a list that the campaign leaves out', async () => {
    const brevo = fakeBrevo({ 1: crowd(4), 2: [person(2)] }, { listIds: [1], exclusionListIds: [2] })
    expect((await adapterFor(brevo.fetchImpl, [1, 2, 3]).sendCampaign('7', opts)).sent).toEqual(emails([1, 3]))
    expect(brevo.got).toEqual(emails([1, 3]))
    expect(brevo.campaign.recipients.exclusionListIds).toEqual([2])
  })

  it('and nothing is sent when nobody has it', async () => {
    const brevo = fakeBrevo({ 1: crowd(2) })
    const result = await adapterFor(brevo.fetchImpl, []).sendCampaign('7', opts)
    expect(result).toMatchObject({ sent: [], refused: [{ email: 'p1@example.com' }, { email: 'p2@example.com' }] })
    expect(brevo.paths()).toEqual(['GET /emailCampaigns/7', 'GET /contacts/lists/1', 'GET /contacts/lists/1/contacts', 'GET /emailCampaigns/7'])
  })
})

it('the people are on a new list next to the old one, in steps of 150, and Brevo confirms it before the campaign goes', async () => {
  const brevo = fakeBrevo({ 1: crowd(301) })
  await adapterFor(brevo.fetchImpl, crowd(301).map(({ id }) => id)).sendCampaign('7', opts)
  expect(brevo.paths()).toEqual([
    'GET /emailCampaigns/7', 'GET /contacts/lists/1', 'GET /contacts/lists/1/contacts', 'POST /contacts/lists', 'PUT /contacts/lists/101', 'GET /contacts/lists/101',
    ...Array(3).fill('POST /contacts/lists/101/contacts/add'), 'PUT /emailCampaigns/7', 'GET /emailCampaigns/7', 'POST /emailCampaigns/7/sendNow',
  ])
  expect(brevo.calls.map(({ body }) => body?.ids?.length).filter(Boolean)).toEqual([150, 150, 1])
  expect(brevo.calls[3]!.body).toEqual({ name: 'Campaign 7, people with consent', folderId: 5 })
  expect(brevo.names).toEqual({ 101: await campaignListName('7', 101, [1]) })
  expect(brevo.names[101]).toMatch(/^Campaign 7, people with consent from list 1 \([0-9a-f]{16}\)$/)
  expect(brevo.lists[1]).toHaveLength(301)
})

it('somebody whom Brevo does not add is refused', async () => {
  for (const answer of [{ contacts: { failure: [2] } }, { contacts: {}, failure: ['P2@example.com'] }]) {
    const brevo = fakeBrevo({ 1: crowd(3) }, { listIds: [1] }, { answer: ({ path }) => {
      if (!path.endsWith('/add')) return
      brevo.lists[101]!.push(person(1), person(3))
      return json(answer, 201)
    } })
    const result = await adapterFor(brevo.fetchImpl, [1, 2, 3]).sendCampaign('7', opts)
    expect(result).toMatchObject({ sent: emails([1, 3]), refused: [{ email: 'p2@example.com', code: 'not-accepted' }] })
    expect(brevo.got).toEqual(emails([1, 3]))
  }
})

describe('nothing is sent', () => {
  it.each([
    ['the campaign can not be read', 'GET /emailCampaigns/7'],
    ['a list can not be read', 'GET /contacts/lists/1/contacts'],
    ['its name can not be read', 'GET /contacts/lists/1'],
    ['the new list can not be made', 'POST /contacts/lists'],
    ['the new list can not get its name', 'PUT /contacts/lists/101'],
    ['nobody can say if it has its name', 'GET /contacts/lists/101'],
    ['people can not be added to it', 'POST /contacts/lists/101/contacts/add'],
    ['the campaign can not be changed', 'PUT /emailCampaigns/7'],
  ])('when %s, and the campaign keeps its lists', async (_, broken) => {
    let failed = false
    const brevo = fakeBrevo({ 1: crowd(3) }, { listIds: [1] }, { answer: ({ method, path }) => {
      if (failed || `${method} ${path}` !== broken) return
      failed = true
      return json({ message: 'words' }, 500)
    } })
    await expect(adapterFor(brevo.fetchImpl, [1, 2, 3]).sendCampaign('7', opts)).rejects.toMatchObject({ name: 'MarketingProviderError', retryable: true, cause: { status: 500 } })
    expect(brevo.got).toEqual([])
    expect(brevo.campaign.recipients.listIds).toEqual([1])
    expect(Object.keys(brevo.lists)).toEqual(['1'])
  })

  it.each([
    ['a page is missing', { contacts: [], count: 3 }],
    ['the number of people is missing', { contacts: crowd(3) }],
    ['the answer is another one', { message: 'words' }],
    ['the answer is empty', null],
  ])('when %s', async (_, body) => {
    const brevo = fakeBrevo({ 1: crowd(3) }, { listIds: [1] }, { answer: ({ path }) => (path.endsWith('/contacts') ? json(body) : undefined) })
    await expect(adapterFor(brevo.fetchImpl, [1, 2, 3]).sendCampaign('7', opts)).rejects.toMatchObject({ message: 'brevo invalid response' })
    expect(brevo.paths().at(-1)).toBe('GET /contacts/lists/1/contacts')
  })

  it('when Brevo adds the new list to the old one', async () => {
    let first = true
    const brevo = fakeBrevo({ 1: crowd(3) }, { listIds: [1] }, { answer: ({ method, path, body }) => {
      if (method !== 'PUT' || path !== '/emailCampaigns/7' || !first) return
      first = false
      brevo.campaign.recipients = { listIds: [1, ...body.recipients.listIds] }
      return json(undefined, 204)
    } })
    await expect(adapterFor(brevo.fetchImpl, [1, 2]).sendCampaign('7', opts)).rejects.toMatchObject({ message: 'brevo did not limit the campaign to the people with consent' })
    expect(brevo.got).toEqual([])
    expect(Object.keys(brevo.lists)).toEqual(['1', '101'])
  })

  it('when Brevo cuts the name of the new list, which says where its people came from', async () => {
    const brevo = fakeBrevo({ 1: crowd(3) }, { listIds: [1] }, { answer: ({ method, path, body }) => {
      if (method !== 'PUT' || path !== '/contacts/lists/101') return
      brevo.names[101] = body.name.slice(0, 40)
      return json(undefined, 204)
    } })
    await expect(adapterFor(brevo.fetchImpl, [1, 2, 3]).sendCampaign('7', opts)).rejects.toMatchObject({ message: 'brevo did not keep the name of the new list' })
    expect([brevo.got, brevo.campaign.recipients.listIds, Object.keys(brevo.lists)]).toEqual([[], [1], ['1']])
  })

  it.each([
    ['has no recipients', {}, 'brevo invalid response'],
    ['has no lists', { recipients: {} }, 'brevo did not limit the campaign to the people with consent'],
  ])('when the changed campaign %s in the answer of Brevo', async (_, answer, message) => {
    let changed = false
    const brevo = fakeBrevo({ 1: crowd(3) }, { listIds: [1] }, { answer: ({ method, path }) => {
      if (path !== '/emailCampaigns/7') return
      if (method === 'PUT') changed = true
      else if (changed) return json({ id: 7, status: 'draft', ...answer })
    } })
    await expect(adapterFor(brevo.fetchImpl, [1, 2]).sendCampaign('7', opts)).rejects.toMatchObject({ name: 'MarketingProviderError', message })
    expect(brevo.got).toEqual([])
  })

  it('when the campaign goes to a segment, whose people nobody has checked, or when it has been sent', async () => {
    const segment = fakeBrevo({ 1: crowd(3) }, { listIds: [1], segmentIds: [4] })
    await expect(adapterFor(segment.fetchImpl, [1, 2, 3]).sendCampaign('7', opts)).rejects.toMatchObject({ message: 'brevo campaign goes to a segment, and nobody can check its people', retryable: false })
    expect([segment.got, segment.calls.length]).toEqual([[], 1])
    for (const [status, message] of [['sent', 'brevo has sent this campaign already'], ['in_process', 'brevo has sent this campaign already'], ['archive', 'brevo has archived this campaign already']] as const) {
      const sent = fakeBrevo({ 1: crowd(3) }, { listIds: [1] }, { status })
      await expect(adapterFor(sent.fetchImpl, [1, 2, 3]).sendCampaign('7', opts)).rejects.toMatchObject({ message, retryable: false })
      expect([sent.got, sent.calls.length]).toEqual([[], 1])
    }
  })
})

describe('a list that changes while it is read', () => {
  const reading = (change: (list: Contact[]) => void) => {
    let pages = 0
    const brevo = fakeBrevo({ 1: crowd(501) }, { listIds: [1] }, { answer: ({ method, path }) => {
      if (method === 'GET' && path === '/contacts/lists/1/contacts' && ++pages === 2) change(brevo.lists[1]!)
    } })
    return brevo
  }
  const everybody = crowd(501).map(({ id }) => id)

  it('is an error when somebody leaves, because another one was on no page', async () => {
    const brevo = reading((list) => { list.shift() })
    await expect(adapterFor(brevo.fetchImpl, everybody).sendCampaign('7', opts)).rejects.toMatchObject({ message: 'brevo changed while it was read', retryable: true })
    expect(brevo.got).toEqual([])
    expect(brevo.campaign.recipients.listIds).toEqual([1])
  })

  it('is fine when somebody joins, who gets the next campaign', async () => {
    const brevo = reading((list) => { list.unshift(person(999)) })
    expect((await adapterFor(brevo.fetchImpl, [...everybody, 999]).sendCampaign('7', opts)).sent).toEqual(emails(everybody))
    expect(brevo.got).toEqual(emails(everybody))
  })
})

describe('a call that fails while another one has the campaign', () => {
  it.each(['draft', 'queued'])('leaves the checked list of the other one: %s', async (status) => {
    const brevo = fakeBrevo({ 1: crowd(3), 50: [person(1)] }, { listIds: [1] }, { answer: ({ path }) => {
      if (!path.endsWith('/add')) return
      Object.assign(brevo.campaign, { status, recipients: { listIds: [50] } })
      return json({ message: 'words' }, 500)
    } })
    await expect(adapterFor(brevo.fetchImpl, [1]).sendCampaign('7', opts)).rejects.toMatchObject({ cause: { status: 500 } })
    expect(brevo.campaign.recipients.listIds).toEqual([50])
    expect(Object.keys(brevo.lists)).toEqual(['1', '50'])
  })

  it('leaves its own checked list when the campaign has been started', async () => {
    const brevo = fakeBrevo({ 1: crowd(3) }, { listIds: [1] }, { answer: ({ path }) => {
      if (!path.endsWith('/sendNow')) return
      brevo.campaign.status = 'queued'
      return json({ code: 'campaign_processing' }, 400)
    } })
    await expect(adapterFor(brevo.fetchImpl, [1]).sendCampaign('7', opts)).rejects.toMatchObject({ cause: { status: 400 } })
    expect(brevo.campaign.recipients.listIds).toEqual([101])
    expect(brevo.lists[101]!.map(({ id }) => id)).toEqual([1])
  })
})

it('a campaign that would lose a segment that it leaves out is not sent', async () => {
  let reads = 0
  const brevo = fakeBrevo({ 1: crowd(2) }, { listIds: [1] }, { answer: ({ method, path }) => {
    if (method !== 'GET' || path !== '/emailCampaigns/7') return
    reads += 1
    return json({ id: 7, status: 'draft', recipients: { lists: brevo.campaign.recipients.listIds, exclusionLists: [], excludedSegments: reads === 1 ? [4] : [] } })
  } })
  await expect(adapterFor(brevo.fetchImpl, [1, 2]).sendCampaign('7', opts)).rejects.toMatchObject({ message: 'brevo did not limit the campaign to the people with consent' })
  expect(brevo.got).toEqual([])
})

it('a campaign that Brevo refuses to start keeps the checked list, and so does one that may be on its way', async () => {
  const refused = fakeBrevo({ 1: crowd(2) }, { listIds: [1] }, { answer: ({ path }) => (path.endsWith('/sendNow') ? json({ message: 'no credit' }, 402) : undefined) })
  await expect(adapterFor(refused.fetchImpl, [1]).sendCampaign('7', opts)).rejects.toMatchObject({ cause: { status: 402 } })
  expect([refused.campaign.recipients.listIds, refused.lists[101]!.map(({ id }) => id)]).toEqual([[101], [1]])

  const lost = fakeBrevo({ 1: crowd(2) }, { listIds: [1] }, { answer: ({ path }) => { if (path.endsWith('/sendNow')) throw new TypeError('connection lost') } })
  await expect(adapterFor(lost.fetchImpl, [1]).sendCampaign('7', opts)).rejects.toMatchObject({ message: 'brevo request failed', retryable: true })
  expect([lost.campaign.recipients.listIds, lost.lists[101]!.length]).toEqual([[101], 1])
})

describe('a campaign that has its checked list already', () => {
  const at = '2027-01-14T09:00:00.000Z'

  it('is checked again from the lists that it had first, when it gets another time', async () => {
    const brevo = fakeBrevo({ 1: crowd(4), 2: [person(5)] }, { listIds: [1, 2] })
    const adapter = adapterFor(brevo.fetchImpl, [1, 2, 3, 5, 6, 7])
    expect(await scheduleCampaign(adapter, '7', at, opts)).toMatchObject({ sent: emails([1, 2, 3, 5]) })
    expect(brevo.names[102]).toBe(await campaignListName('7', 102, [1, 2]))

    brevo.lists[1]![0]!.listUnsubscribed = [1]
    brevo.lists[1]!.splice(1, 1)
    brevo.lists[1]!.push(person(6), person(8))
    brevo.lists[2]!.push(person(7))
    expect(await scheduleCampaign(adapter, '7', at, opts)).toMatchObject({
      sent: emails([3, 6, 5, 7]),
      refused: [{ email: 'p1@example.com', code: 'suppressed' }, { email: 'p4@example.com', code: 'unconfirmed-consent' }, { email: 'p8@example.com', code: 'unconfirmed-consent' }],
    })
    expect(brevo.campaign).toMatchObject({ status: 'queued', recipients: { listIds: [202] } })
    expect(brevo.lists[202]!.map(({ id }) => id)).toEqual([3, 6, 5, 7])
    expect(brevo.names[202]).toBe(await campaignListName('7', 202, [1, 2]))
  })

  it('is checked again when Brevo has refused to start it', async () => {
    let credit = false
    const brevo = fakeBrevo({ 1: crowd(2) }, { listIds: [1] }, { answer: ({ path }) => (path.endsWith('/sendNow') && !credit ? json({ message: 'no credit' }, 402) : undefined) })
    const adapter = adapterFor(brevo.fetchImpl, [1, 3])
    await expect(adapter.sendCampaign('7', opts)).rejects.toMatchObject({ cause: { status: 402 } })
    credit = true
    brevo.lists[1]!.push(person(3))
    expect((await adapter.sendCampaign('7', opts)).sent).toEqual(emails([1, 3]))
    expect(brevo.got).toEqual(emails([1, 3]))
  })

  it('is checked the same way as a copy, and together with a list that somebody has added', async () => {
    const brevo = fakeBrevo({ 1: crowd(2), 3: [person(4)], 101: [] }, { listIds: [101, 3] })
    brevo.names[101] = await campaignListName('6', 101, [1])
    expect((await adapterFor(brevo.fetchImpl, [1, 2, 4]).sendCampaign('7', opts)).sent).toEqual(emails([1, 2, 4]))
    expect(brevo.names[201]).toBe(await campaignListName('7', 201, [1, 3]))
  })

  it('is not sent when one of the first lists is gone', async () => {
    const brevo = fakeBrevo({ 101: [person(1)] }, { listIds: [101] })
    brevo.names[101] = await campaignListName('7', 101, [1])
    await expect(adapterFor(brevo.fetchImpl, [1]).sendCampaign('7', opts)).rejects.toMatchObject({ cause: { status: 404 } })
    expect([brevo.got, Object.keys(brevo.lists)]).toEqual([[], ['101']])
  })

  it('is suspended when nobody may get it any more, and a draft stays a draft', async () => {
    for (const [status, after] of [['queued', 'suspended'], ['draft', 'draft']] as const) {
      const brevo = fakeBrevo({ 1: crowd(2), 101: crowd(2) }, { listIds: [101] }, { status })
      brevo.names[101] = await campaignListName('7', 101, [1])
      expect(await scheduleCampaign(adapterFor(brevo.fetchImpl, []), '7', at, opts)).toMatchObject({ sent: [] })
      expect(brevo.campaign).toMatchObject({ status: after, scheduledAt: undefined })
    }
  })

  it.each([['queued', 'suspended'], ['sent', 'sent']])('and so is one that another call has started meanwhile, unless it is out: %s', async (started, after) => {
    const brevo = fakeBrevo({ 1: crowd(2) }, { listIds: [1] }, { answer: ({ path }) => { if (path.endsWith('/contacts')) brevo.campaign.status = started } })
    expect(await adapterFor(brevo.fetchImpl, []).sendCampaign('7', opts)).toMatchObject({ sent: [] })
    expect(brevo.campaign.status).toBe(after)
  })
})

it('somebody who has unsubscribed from the list of an earlier campaign gets no other one to the same people', async () => {
  const brevo = fakeBrevo({ 1: [person(1), person(2, { listUnsubscribed: [101] }), person(3, { listUnsubscribed: [102] })], 101: [], 102: [] })
  Object.assign(brevo.names, { 101: await campaignListName('6', 101, [1, 4]), 102: await campaignListName('5', 102, [4]) })
  const result = await adapterFor(brevo.fetchImpl, [1, 2, 3]).sendCampaign('7', opts)
  expect(result).toMatchObject({ sent: emails([1, 3]), refused: [{ email: 'p2@example.com', code: 'suppressed' }] })
  expect(brevo.got).toEqual(emails([1, 3]))
})

describe('two calls for one campaign at once', () => {
  const steps = Array.from({ length: 13 }, (_, step) => step)
  it.each(steps)('reach only people who are checked, and those once: the second one comes at step %s', async (comesAt) => {
    for (const fails of steps) {
      let step = 0
      let running = 'first'
      let secondSent: boolean | undefined
      const brevo = fakeBrevo({ 1: crowd(3) }, { listIds: [1] }, { answer: async () => {
        if (running === 'second') return step++ === fails ? json({ message: 'words' }, 500) : undefined
        if (secondSent !== undefined || step++ !== comesAt) return undefined
        running = 'second'
        step = 0
        secondSent = await sends()
        running = 'first'
        return undefined
      } })
      const adapter = adapterFor(brevo.fetchImpl, [1, 2])
      const sends = (): Promise<boolean> => adapter.sendCampaign('7', opts).then(() => true, () => false)
      const firstSent = await sends()
      expect(brevo.got, `the second one fails at step ${fails}`).toEqual(firstSent || secondSent ? emails([1, 2]) : [])
    }
  })

  it.each(steps)('send it once when an answer is lost, and so does a call after them: the second one comes at step %s', async (comesAt) => {
    for (const whose of ['first', 'second'] as const) for (const loses of steps) {
      const brevo = fakeBrevo({ 1: crowd(3) })
      const taken = { first: 0, second: 0 }
      let running: 'first' | 'second' = 'first'
      let secondSent: boolean | undefined
      const fetchImpl = (async (url, init) => {
        const call = running
        const step = taken[call]++
        if (call === 'first' && step === comesAt) {
          running = 'second'
          secondSent = await sends()
          running = 'first'
        }
        const response = await brevo.fetchImpl(url, init)
        if (call === whose && step === loses) throw new TypeError('connection lost') // after Brevo did what it was asked for
        return response
      }) as typeof fetch
      const adapter = adapterFor(fetchImpl, [1, 2])
      const sends = (): Promise<boolean> => adapter.sendCampaign('7', opts).then(() => true, () => false)
      const at = `the ${whose} one loses the answer at step ${loses}`
      const firstSent = await sends()
      if (firstSent || secondSent) expect(brevo.got, at).toEqual(emails([1, 2]))
      await sends()
      expect(brevo.got, at).toEqual(emails([1, 2]))
    }
  })
})

describe('too many requests', () => {
  let waits: number[] = []
  beforeEach(() => {
    waits = []
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms: number) => { waits.push(ms); queueMicrotask(run); return 0 }) as never)
  })
  afterEach(() => { vi.restoreAllMocks() })
  const busy = (seconds?: number) => json({ message: 'slow down' }, 429, seconds === undefined ? {} : { 'x-sib-ratelimit-reset': String(seconds) })

  it.each([[30, 30_000], [undefined, 1000]])('are made again after the time that Brevo asks for: %s seconds', async (seconds, ms) => {
    let times = 0
    const brevo = fakeBrevo({ 1: crowd(2) }, { listIds: [1] }, { answer: ({ path }) => (path.endsWith('/contacts') && times++ < 2 ? busy(seconds) : undefined) })
    expect((await adapterFor(brevo.fetchImpl, [1, 2]).sendCampaign('7', opts)).sent).toEqual(emails([1, 2]))
    expect(waits).toEqual([ms, ms])
    expect(brevo.got).toEqual(emails([1, 2]))
  })

  it('and when Brevo asks for more than a minute, the error says so and nothing is sent', async () => {
    const brevo = fakeBrevo({ 1: crowd(2) }, { listIds: [1] }, { answer: ({ path }) => (path.endsWith('/contacts') ? busy(1800) : undefined) })
    await expect(adapterFor(brevo.fetchImpl, [1, 2]).sendCampaign('7', opts)).rejects.toMatchObject({ retryable: true, retryAfterMs: 1_800_000, cause: { status: 429 } })
    expect(brevo.calls).toHaveLength(3)
    expect(waits).toEqual([])
  })

  it('but not for ever', async () => {
    const brevo = fakeBrevo({ 1: crowd(2) }, { listIds: [1] }, { answer: ({ path }) => (path.endsWith('/contacts') ? busy(1) : undefined) })
    await expect(adapterFor(brevo.fetchImpl, [1, 2]).sendCampaign('7', opts)).rejects.toMatchObject({ retryAfterMs: 1000 })
    expect(waits).toHaveLength(9)
  })
})

describe('a campaign for later', () => {
  const at = '2027-01-14T09:00:00.000Z'
  it('goes to the people with consent only, too', async () => {
    const brevo = fakeBrevo({ 1: crowd(3) })
    const result = await scheduleCampaign(adapterFor(brevo.fetchImpl, [1, 3]), '7', at, opts)
    expect(result).toMatchObject({ sent: emails([1, 3]), refused: [{ email: 'p2@example.com' }] })
    expect(brevo.campaign.scheduledAt).toBe(at)
    expect(brevo.lists[brevo.campaign.recipients.listIds[0]!]!.map(({ id }) => id)).toEqual([1, 3])
    expect(brevo.paths().some((path) => path.endsWith('/sendNow'))).toBe(false)
  })

  it('is refused without what the check needs, and when nobody may get it', async () => {
    const brevo = fakeBrevo({ 1: crowd(3) })
    await expect(scheduleCampaign(adapterFor(brevo.fetchImpl, [1]), '7', at)).rejects.toMatchObject({ message: 'brevo needs opts.legal to schedule a campaign, because it checks who may get it' })
    expect(brevo.calls).toEqual([])
    expect(await scheduleCampaign(adapterFor(brevo.fetchImpl, []), '7', at, opts)).toMatchObject({ sent: [] })
    expect(brevo.campaign.scheduledAt).toBeUndefined()
  })
})
