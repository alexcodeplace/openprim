import { describe, expect, it } from 'vitest'
import { brevo as brevoMarketing } from './brevo.js'
import { campaignListName } from './brevo-lists.js'
import { createMemoryComplianceStore } from './compliance.js'

type List = { id: number; name: string }
type Campaign = { id: number; status: string; lists?: number[]; excluded?: number[] }
const json = (body: unknown, status = 200) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function fakeBrevo(
  { lists = [], email = [], sms = [], whatsapp = [] }: { lists?: List[]; email?: Campaign[]; sms?: Campaign[]; whatsapp?: Campaign[] },
  answer?: (path: string, method: string) => Response | undefined | void,
) {
  const calls: string[] = []
  const recipients = ({ lists: used = [], excluded = [] }: Campaign) => ({ lists: used, exclusionLists: excluded })
  const fetchImpl = (async (url, init) => {
    const { pathname, searchParams } = new URL(String(url))
    const path = pathname.replace('/v3', '')
    calls.push(`${init!.method} ${path}`)
    const special = answer?.(path, init!.method!)
    if (special) return special
    const page = <T>(all: T[]) => all.slice(Number(searchParams.get('offset')), Number(searchParams.get('offset')) + Number(searchParams.get('limit')))
    if (init!.method === 'DELETE') { lists.splice(lists.findIndex(({ id }) => path.endsWith(`/${id}`)), 1); return json(undefined, 204) }
    if (path === '/contacts/lists') return json({ count: lists.length, lists: page(lists) })
    if (path === '/emailCampaigns') return json({ count: email.length, campaigns: page(email).map((campaign) => ({ id: campaign.id, status: campaign.status, recipients: recipients(campaign) })) })
    if (path === '/smsCampaigns') return json({ count: sms.length, campaigns: page(sms).map((campaign) => ({ id: campaign.id, status: campaign.status, recipients: recipients(campaign) })) })
    if (path === '/whatsappCampaigns') return json({ count: whatsapp.length, campaigns: page(whatsapp).map(({ id, status }) => ({ id, campaignStatus: status })) })
    const { lists: includedLists, excluded: excludedLists } = whatsapp.find(({ id }) => path === `/whatsappCampaigns/${id}`)!
    return json({ recipients: { includedLists, excludedLists } })
  }) as typeof fetch
  const adapter = brevoMarketing({ apiKey: 'key', fetch: fetchImpl, senderEmail: 'news@example.com', complianceStore: createMemoryComplianceStore() })
  return { clean: () => adapter.deleteFinishedCampaignLists(), calls, left: () => lists.map(({ id }) => id) }
}
const ours = async (id: number, campaignId: number, from = [1]): Promise<List> => ({ id, name: await campaignListName(String(campaignId), id, from) })
const sent = (id: number, lists: number[] = []): Campaign => ({ id, status: 'sent', lists })

describe('the lists of campaigns that are done', () => {
  it('are deleted, and no other list is', async () => {
    const copy = (await ours(101, 7)).name
    const brevo = fakeBrevo({
      lists: [
        { id: 1, name: 'News' },
        await ours(101, 7),
        { id: 102, name: copy },
        { id: 103, name: 'Campaign 7, people with consent' },
        { id: 104, name: `${(await ours(104, 7)).name} for Ada` },
        await ours(105, 9, [1, 2]), // a campaign that nobody has any more
        { id: 106, name: (await ours(106, 7)).name.replace('list 1', 'list 2') },
      ],
      email: [sent(7, [101])],
    })
    expect(await brevo.clean()).toEqual({ deleted: ['101', '105'], kept: [] })
    expect(brevo.left()).toEqual([1, 102, 103, 104, 106])
  })

  it.each(['draft', 'queued', 'suspended', 'in_process', 'in_review', 'cancelling', 'cancelled', 'archive', 'a new one'])('stay while their campaign is not sent: %s', async (status) => {
    const brevo = fakeBrevo({ lists: [await ours(101, 7), await ours(102, 7)], email: [{ id: 7, status, lists: [102] }] })
    expect(await brevo.clean()).toEqual({ deleted: [], kept: ['101', '102'] })
    expect(brevo.left()).toEqual([101, 102])
  })

  it('stay while another campaign goes to them or leaves them out', async () => {
    const lists = await Promise.all([101, 102, 103, 104, 105, 106].map((id) => ours(id, 7)))
    const brevo = fakeBrevo({
      lists,
      email: [sent(7, [101]), { id: 8, status: 'draft', lists: [101] }, { id: 9, status: 'queued', excluded: [102] }],
      sms: [sent(1, [106]), { id: 2, status: 'draft', lists: [103] }],
      whatsapp: [sent(1, [106]), { id: 2, status: 'scheduled', lists: [104] }, { id: 3, status: 'draft', excluded: [105] }],
    })
    expect(await brevo.clean()).toEqual({ deleted: ['106'], kept: ['101', '102', '103', '104', '105'] })
    expect(brevo.calls.filter((call) => call.startsWith('GET /whatsappCampaigns/'))).toEqual(['GET /whatsappCampaigns/2', 'GET /whatsappCampaigns/3'])
  })

  it('are found in accounts of any size', async () => {
    const news = Array.from({ length: 120 }, (_, n) => ({ id: n + 1, name: `News ${n}` }))
    const email = Array.from({ length: 130 }, (_, n) => sent(n + 1))
    const brevo = fakeBrevo({ lists: [...news, await ours(201, 129), await ours(202, 130)], email: [...email.slice(0, 129), { id: 130, status: 'queued', lists: [202] }] })
    expect(await brevo.clean()).toEqual({ deleted: ['201'], kept: ['202'] })
  })

  it('are not looked for further when there are none', async () => {
    const brevo = fakeBrevo({ lists: [{ id: 1, name: 'News' }] })
    expect(await brevo.clean()).toEqual({ deleted: [], kept: [] })
    expect(brevo.calls).toEqual(['GET /contacts/lists'])
  })
})

describe('nothing is deleted', () => {
  it.each(['/contacts/lists', '/emailCampaigns', '/smsCampaigns', '/whatsappCampaigns', '/whatsappCampaigns/2'])('when %s can not be read', async (broken) => {
    const brevo = fakeBrevo({ lists: [await ours(101, 7)], email: [sent(7)], whatsapp: [{ id: 2, status: 'draft' }] }, (path) => (path === broken ? json({ message: 'words' }, 403) : undefined))
    await expect(brevo.clean()).rejects.toMatchObject({ name: 'MarketingProviderError', cause: { status: 403 } })
    expect(brevo.left()).toEqual([101])
  })

  it.each([51, 53])('when the campaigns change while they are read, because one could be missed: %s and not 52', async (count) => {
    let reads = 0
    const page = Array.from({ length: 50 }, (_, n) => ({ id: n + 1, status: 'sent', recipients: { lists: [], exclusionLists: [] } }))
    const brevo = fakeBrevo({ lists: [await ours(101, 7)] }, (path) => {
      if (path !== '/emailCampaigns') return
      reads += 1
      return reads === 1 ? json({ count: 52, campaigns: page }) : json({ count, campaigns: [{ ...page[0], id: 52 }] })
    })
    await expect(brevo.clean()).rejects.toMatchObject({ message: 'brevo changed while it was read', retryable: true })
    expect(brevo.left()).toEqual([101])
  })

  it('when a campaign that is not sent does not say where it goes', async () => {
    const brevo = fakeBrevo({ lists: [await ours(101, 7)] }, (path) => (path === '/emailCampaigns' ? json({ count: 1, campaigns: [{ id: 8, status: 'draft' }] }) : undefined))
    await expect(brevo.clean()).rejects.toMatchObject({ message: 'brevo invalid response' })
    expect(brevo.left()).toEqual([101])
  })
})

it('a list that is gone already counts as deleted, and one that Brevo does not give up is kept', async () => {
  const lists = [await ours(101, 7), await ours(102, 7), await ours(103, 7)]
  const brevo = fakeBrevo({ lists, email: [sent(7)] }, (path, method) => {
    if (method !== 'DELETE') return
    if (path.endsWith('/101')) return json({ code: 'document_not_found' }, 404)
    return path.endsWith('/102') ? json({ code: 'bad_request' }, 400) : undefined
  })
  expect(await brevo.clean()).toEqual({ deleted: ['101', '103'], kept: ['102'] })
})
