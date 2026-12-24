import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/pglite'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { affiliateEnrollmentsTable, referralLinksTable } from '@openprim/affiliate/schema'
import { _resetVelocityMap, type ConfiguredSecurityPipelineInput } from '@openprim/affiliate/security'
import type { Actor } from '@openprim/util/actor'
import {
  enrollAffiliate, getAffiliateEnrollment, setAffiliateEnrollmentStatus,
  createProgramLink, setProgramLinkActive, listProgramLinks,
  recordProgramClick, resolveProgramAttribution, pushProgramsSchema,
  programsDbSchema, programTerms, programClick, ProgramError, isProgramError,
  type ProgramsDbSchema,
} from './programs.js'

const owner: Actor = { userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', capabilities: [] }
const other: Actor = { userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', capabilities: [] }
const admin: Actor = { userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }
const visitor = 'visitor_reference_with_enough_entropy_1'
const anotherVisitor = 'visitor_reference_with_enough_entropy_2'
const linkInput = (operationId: string, kind: 'affiliate' | 'referral' = 'affiliate') => ({
  operationId, programKey: 'partners', kind, targetPath: '/products/example?campaign=summer',
})
function security(): ConfiguredSecurityPipelineInput {
  return {
    ipHash: '0123456789abcdef', refererUrl: 'https://publisher.example/post',
    userAgent: 'BrowserFixture', country: 'US',
    secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
    settings: { brandKeywordBlocklist: [], disallowedRefererHosts: [], couponDomains: [], allowedCountries: ['US'] },
  }
}
const clickInput = (code: string, operationId = 'click-one') => ({
  code, operationId, visitorRef: visitor, windowSeconds: 3600, security: security(),
})
let db: ReturnType<typeof createPgliteClient<ProgramsDbSchema>>
const enroll = (actor = owner, termsVersion = 'terms-v1') => db.transaction(tx => enrollAffiliate(tx, actor, { accepted: true, termsVersion }))
const create = (operationId = 'link-one', kind: 'affiliate' | 'referral' = 'affiliate', actor = owner) =>
  db.transaction(tx => createProgramLink(tx, actor, linkInput(operationId, kind)))
const click = (code: string, operationId = 'click-one') => db.transaction(tx => recordProgramClick(tx, clickInput(code, operationId)))
async function receipt(code: string, operationId = 'click-one'): Promise<string> {
  const result = await click(code, operationId)
  expect(result.accepted).toBe(true)
  if (!result.accepted) throw new Error('Expected a valid visitor receipt')
  return result.receiptId
}
const select = (receiptId: string, model: 'first-click' | 'last-click' = 'last-click', visitorRef = visitor, programKey = 'partners') =>
  db.transaction(tx => resolveProgramAttribution(tx, { receiptId, visitorRef, programKey, model }))

beforeAll(async () => {
  db = createPgliteClient({ schema: programsDbSchema })
  // Original affiliate-owned tables deliberately contain no modern metadata.
  // The public capability upgrade must preserve and extend this base.
  await db.execute(sql`CREATE TABLE affiliate_enrollments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE,
    status text NOT NULL, commission_pct integer, enrolled_at timestamptz NOT NULL DEFAULT now(),
    suspended_at timestamptz, suspended_reason text, stripe_account_id text UNIQUE,
    stripe_status text NOT NULL DEFAULT 'none', stripe_payouts_enabled boolean NOT NULL DEFAULT false,
    stripe_updated_at timestamptz, tos_accepted_at timestamptz NOT NULL, tos_version text NOT NULL
  )`)
  await db.execute(sql`CREATE TABLE referral_links (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid NOT NULL,
    code text NOT NULL UNIQUE, kind text NOT NULL DEFAULT 'referral', commission_pct_override integer,
    commission_window_days_override integer, active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
  )`)
  await pushProgramsSchema(db)
})
beforeEach(async () => {
  await db.execute(sql`TRUNCATE affiliate_program_click, affiliate_program_terms, referral_links, affiliate_enrollments CASCADE`)
  _resetVelocityMap()
})
afterAll(async () => { await db?.$client.close() })

describe('programs membership and attribution', () => {
  it('enrolls with explicit accepted terms and returns no provider verification claim', async () => {
    const result = await enroll()
    expect(result).toMatchObject({ userId: owner.userId, status: 'active', termsVersion: 'terms-v1' })
    expect(result.termsAcceptedAt).toBeInstanceOf(Date)
    expect(Object.keys(result).sort()).toEqual(['enrolledAt', 'id', 'status', 'suspendedAt', 'suspensionReason', 'termsAcceptedAt', 'termsVersion', 'userId'])
    expect(await enroll()).toEqual(result)
    await expect(db.transaction(tx => enrollAffiliate(tx, other, { accepted: false, termsVersion: 'terms-v1' } as unknown as Parameters<typeof enrollAffiliate>[2])))
      .rejects.toMatchObject({ code: 'PROGRAM_INVALID_INPUT' })
    expect(await getAffiliateEnrollment(db, other, other.userId)).toBeNull()
  })

  it('retains prior consent and never rolls current terms backwards on replay', async () => {
    const first = await enroll()
    const next = await enroll(owner, 'terms-v2')
    expect(next.id).toBe(first.id)
    expect(next.termsVersion).toBe('terms-v2')
    expect(await enroll(owner, 'terms-v1')).toEqual(next)
    const terms = await db.select().from(programTerms).where(eq(programTerms.enrollmentId, first.id))
    expect(terms.map(row => row.termsVersion).sort()).toEqual(['terms-v1', 'terms-v2'])
    expect(terms.find(row => row.termsVersion === 'terms-v1')?.acceptedAt).toEqual(first.termsAcceptedAt)
  })

  it('preserves real suspension/revocation on enrollment and requires explicit admin reactivation', async () => {
    await enroll()
    const suspended = await db.transaction(tx => setAffiliateEnrollmentStatus(tx, admin, { ownerUserId: owner.userId, status: 'suspended', reason: 'review-required' }))
    expect(suspended.status).toBe('suspended')
    expect(await enroll()).toEqual(suspended)
    await db.transaction(tx => setAffiliateEnrollmentStatus(tx, admin, { ownerUserId: owner.userId, status: 'revoked', reason: 'policy-revoked' }))
    const reaccepted = await enroll(owner, 'terms-v2')
    expect(reaccepted.status).toBe('revoked')
    expect(reaccepted.suspensionReason).toBe('policy-revoked')
    const active = await db.transaction(tx => setAffiliateEnrollmentStatus(tx, admin, { ownerUserId: owner.userId, status: 'active', reason: null }))
    expect(active).toMatchObject({ status: 'active', suspendedAt: null, suspensionReason: null })
  })

  it('enforces owner reads and admin status gates before effects without an existence oracle', async () => {
    const membership = await enroll()
    expect(await getAffiliateEnrollment(db, other, owner.userId)).toBeNull()
    expect(await getAffiliateEnrollment(db, other, admin.userId)).toBeNull()
    expect(await getAffiliateEnrollment(db, admin, owner.userId)).toEqual(membership)
    for (const userId of [owner.userId, admin.userId]) {
      await expect(db.transaction(tx => setAffiliateEnrollmentStatus(tx, other, { ownerUserId: userId, status: 'active', reason: null })))
        .rejects.toMatchObject({ code: 'PROGRAM_FORBIDDEN' })
    }
    expect(await getAffiliateEnrollment(db, owner, owner.userId)).toEqual(membership)
  })

  it('requires affiliate membership but does not fabricate it for customer referral links', async () => {
    await expect(create()).rejects.toMatchObject({ code: 'PROGRAM_INACTIVE' })
    const referral = await create('customer-share', 'referral')
    expect(referral.kind).toBe('referral')
    expect(await getAffiliateEnrollment(db, owner, owner.userId)).toBeNull()
    await enroll()
    const affiliate = await create()
    expect(affiliate).toMatchObject({ ownerUserId: owner.userId, programKey: 'partners', kind: 'affiliate', active: true })
    expect(affiliate.code).toMatch(/^[A-F0-9]{32}$/)
  })

  it('replays a link source identity without changing code or reactivating the original', async () => {
    await enroll()
    const first = await create()
    expect(await create()).toEqual(first)
    await db.transaction(tx => setProgramLinkActive(tx, owner, { linkId: first.id, active: false }))
    expect(await create()).toMatchObject({ id: first.id, code: first.code, active: false })
    await expect(db.transaction(tx => createProgramLink(tx, owner, { ...linkInput('link-one'), targetPath: '/other' })))
      .rejects.toMatchObject({ code: 'PROGRAM_CONFLICT' })
    await expect(db.transaction(tx => createProgramLink(tx, owner, { ...linkInput('link-one'), programKey: 'different-program' })))
      .rejects.toMatchObject({ code: 'PROGRAM_CONFLICT' })
    expect(await db.select().from(referralLinksTable)).toHaveLength(1)
  })

  it('keeps a link off that an administrator switched off, until an administrator switches it on', async () => {
    const link = await create('share', 'referral')
    const set = (who: Actor, active: boolean) => db.transaction(tx => setProgramLinkActive(tx, who, { linkId: link.id, active }))
    // Links that were off before this column was there count as switched off by their owner.
    await set(owner, false)
    expect((await set(owner, true)).active).toBe(true)
    await set(admin, false)
    await expect(set(owner, true)).rejects.toMatchObject({ code: 'PROGRAM_FORBIDDEN' })
    expect((await set(owner, false)).active).toBe(false)
    await expect(set(owner, true)).rejects.toMatchObject({ code: 'PROGRAM_FORBIDDEN' })
    expect((await set(admin, true)).active).toBe(true)
    await set(owner, false)
    expect((await set(owner, true)).active).toBe(true)
  })

  it('ignores raw ownership and record-ID injection and rejects a foreign active-state write', async () => {
    await enroll()
    const request = { ...linkInput('link-one'), ownerUserId: other.userId, id: other.userId, code: 'ATTACKER' }
    const link = await db.transaction(tx => createProgramLink(tx, owner, request))
    expect(link.ownerUserId).toBe(owner.userId)
    expect(link.id).not.toBe(other.userId)
    expect(link.code).not.toBe('ATTACKER')
    for (const linkId of [link.id, admin.userId]) {
      await expect(db.transaction(tx => setProgramLinkActive(tx, other, { linkId, active: false }))).rejects.toMatchObject({ code: 'PROGRAM_NOT_FOUND' })
    }
    expect((await listProgramLinks(db, owner, { ownerUserId: owner.userId, limit: 10 })).items[0]?.active).toBe(true)
  })

  it.each(['https://evil.example', '//evil.example', '/\\evil.example', '/%2f%2fevil.example', '/%255cevil.example', '/bad%ZZ', '/bad\npath'])('rejects unsafe relative target %s', async targetPath => {
    await expect(db.transaction(tx => createProgramLink(tx, owner, { ...linkInput('link-one', 'referral'), targetPath })))
      .rejects.toMatchObject({ code: 'PROGRAM_INVALID_INPUT' })
    expect(await db.select().from(referralLinksTable)).toHaveLength(0)
  })

  it.each(['/catalog/..//outside.example', '/catalog/%2e%2e//outside.example', '/catalog/../%2foutside.example', '/catalog/%2e%2e/%252foutside.example'])(
    'rejects a relative target that becomes unsafe after URL normalization: %s', async targetPath => {
      await expect(db.transaction(tx => createProgramLink(tx, owner, { ...linkInput('normalized', 'referral'), targetPath })))
        .rejects.toMatchObject({ code: 'PROGRAM_INVALID_INPUT', field: 'targetPath' })
      expect(await db.select().from(referralLinksTable)).toHaveLength(0)
    },
  )

  it('canonicalizes safe dot segments and replays the original link without changing its identity', async () => {
    const input = { ...linkInput('canonical', 'referral'), targetPath: '/catalog/../products/example?offer=one#details' }
    const link = await db.transaction(tx => createProgramLink(tx, owner, input))
    expect(link.targetPath).toBe('/products/example?offer=one#details')
    expect(new URL(link.targetPath, 'https://consumer.example').origin).toBe('https://consumer.example')
    const replay = await db.transaction(tx => createProgramLink(tx, owner, { ...input, targetPath: link.targetPath }))
    expect(replay).toEqual(link)
  })

  it('paginates only the requested owner and program with a stable descending tuple', async () => {
    const one = await create('one', 'referral')
    const two = await create('two', 'referral')
    const three = await create('three', 'referral')
    await create('other-owner', 'referral', other)
    await db.transaction(tx => createProgramLink(tx, owner, { ...linkInput('other-program', 'referral'), programKey: 'other' }))
    for (const [index, link] of [one, two, three].entries()) {
      await db.execute(sql`UPDATE referral_links SET created_at = ${new Date(Date.UTC(2026, 0, index + 1))} WHERE id = ${link.id}`)
    }
    const first = await listProgramLinks(db, owner, { ownerUserId: owner.userId, programKey: 'partners', limit: 2 })
    expect(first.items.map(link => link.id)).toEqual([three.id, two.id])
    expect(first.nextCursor).not.toBeNull()
    const next = await listProgramLinks(db, owner, { ownerUserId: owner.userId, programKey: 'partners', limit: 2, cursor: first.nextCursor! })
    expect(next.items.map(link => link.id)).toEqual([one.id])
    expect(next.nextCursor).toBeNull()
    await expect(listProgramLinks(db, other, { ownerUserId: owner.userId, limit: 10 })).rejects.toMatchObject({ code: 'PROGRAM_NOT_FOUND' })
  })

  it('gives every link once, also when many were made in the same millisecond', async () => {
    const links: Awaited<ReturnType<typeof create>>[] = []
    for (const name of ['one', 'two', 'three', 'four']) links.push(await create(name, 'referral'))
    for (const [index, link] of links.entries()) {
      await db.execute(sql`UPDATE referral_links SET created_at = ${`2026-01-01T00:00:00.123${Math.floor(index / 2)}00Z`}::timestamptz WHERE id = ${link.id}::uuid`)
    }
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page: Awaited<ReturnType<typeof listProgramLinks>> = await listProgramLinks(db, owner, { ownerUserId: owner.userId, limit: 1, cursor })
      seen.push(...page.items.map(link => link.id))
      cursor = page.nextCursor
    } while (cursor)
    expect([...seen].sort()).toEqual(links.map(link => link.id).sort())
    expect(new Set(seen.slice(0, 2))).toEqual(new Set(links.slice(2).map(link => link.id)))
    await expect(listProgramLinks(db, owner, { ownerUserId: owner.userId, limit: 1, cursor: `0000-01-01T00:00:00.000Z|${links[0]!.id}` }))
      .rejects.toMatchObject({ code: 'PROGRAM_INVALID_INPUT', field: 'cursor' })
  })

  it('refuses affiliate activation and new attribution while membership is suspended', async () => {
    await enroll()
    const link = await create()
    const anchor = await receipt(link.code)
    await db.transaction(tx => setAffiliateEnrollmentStatus(tx, admin, { ownerUserId: owner.userId, status: 'suspended', reason: 'review' }))
    expect(await select(anchor)).toBeNull()
    expect(await click(link.code, 'another')).toEqual({ accepted: false, codes: ['PROGRAM_LINK_UNAVAILABLE'] })
    await expect(db.transaction(tx => setProgramLinkActive(tx, owner, { linkId: link.id, active: true }))).rejects.toMatchObject({ code: 'PROGRAM_INACTIVE' })
    expect(await db.transaction(tx => setProgramLinkActive(tx, owner, { linkId: link.id, active: false }))).toMatchObject({ active: false })
  })

  it('stores a server-timed visitor-bound receipt without the raw visitor or HTTP context', async () => {
    const link = await create('share', 'referral')
    const result = await click(link.code)
    expect(result.accepted).toBe(true)
    if (!result.accepted) return
    const attribution = await select(result.receiptId)
    expect(attribution).toMatchObject({ linkId: link.id, beneficiaryUserId: owner.userId, kind: 'referral', programKey: 'partners' })
    expect(attribution!.expiresAt.getTime() - attribution!.clickedAt.getTime()).toBe(3600_000)
    const rows = await db.select().from(programClick)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.visitorHash).toMatch(/^[a-f0-9]{64}$/)
    const stored = JSON.stringify(rows)
    expect(stored).not.toContain(visitor)
    expect(stored).not.toContain('publisher.example')
    expect(stored).not.toContain('BrowserFixture')
    expect(await select(result.receiptId, 'last-click', anotherVisitor)).toBeNull()
    expect(await select(result.receiptId, 'last-click', visitor, 'other')).toBeNull()
  })

  it('pins click replay identity and never extends its original expiry', async () => {
    const link = await create('share', 'referral')
    const first = await click(link.code)
    expect(await click(link.code)).toEqual(first)
    await expect(db.transaction(tx => recordProgramClick(tx, { ...clickInput(link.code), windowSeconds: 7200 })))
      .rejects.toMatchObject({ code: 'PROGRAM_CONFLICT' })
    expect(await db.select().from(programClick)).toHaveLength(1)
  })

  it('uses actual security guards to block programmatic stuffing without writing attribution', async () => {
    const link = await create('share', 'referral')
    const input = clickInput(link.code)
    input.security.secFetch.secFetchMode = 'cors'
    const result = await db.transaction(tx => recordProgramClick(tx, input))
    expect(result.accepted).toBe(false)
    expect(result.codes).toContain('COOKIE_STUFFING')
    expect(await db.select().from(programClick)).toHaveLength(0)
    expect(await click('malformed')).toEqual({ accepted: false, codes: ['PROGRAM_LINK_UNAVAILABLE'] })
  })

  it('selects first or last click within the real anchor horizon and isolates later clicks', async () => {
    const firstLink = await create('one', 'referral')
    const lastLink = await create('two', 'referral', other)
    const firstId = await receipt(firstLink.code, 'one')
    await db.execute(sql`UPDATE affiliate_program_click SET created_at = clock_timestamp() - interval '10 seconds' WHERE id = ${firstId}`)
    const secondId = await receipt(lastLink.code, 'two')
    await db.execute(sql`UPDATE affiliate_program_click SET created_at = clock_timestamp() - interval '5 seconds' WHERE id = ${secondId}`)
    expect(await select(secondId, 'first-click')).toMatchObject({ receiptId: firstId, beneficiaryUserId: owner.userId })
    expect(await select(secondId, 'last-click')).toMatchObject({ receiptId: secondId, beneficiaryUserId: other.userId })
    expect(await select(firstId, 'last-click')).toMatchObject({ receiptId: firstId })
  })

  it('rejects expired, inactive and legacy attribution without renewing or guessing', async () => {
    const link = await create('one', 'referral')
    const result = await click(link.code)
    if (!result.accepted) throw new Error('Expected receipt')
    await db.execute(sql`UPDATE affiliate_program_click SET created_at = clock_timestamp() - interval '2 seconds', expires_at = clock_timestamp() - interval '1 second' WHERE id = ${result.receiptId}`)
    expect(await select(result.receiptId)).toBeNull()
    const repeated = await click(link.code)
    expect(repeated.accepted).toBe(true)
    if (repeated.accepted) expect(repeated.expiresAt.getTime()).toBeLessThan(Date.now())
    await db.transaction(tx => setProgramLinkActive(tx, owner, { linkId: link.id, active: false }))
    expect(await click(link.code, 'new-attempt')).toEqual({ accepted: false, codes: ['PROGRAM_LINK_UNAVAILABLE'] })
    const legacyCode = 'ABCDEF0123456789ABCDEF0123456789'
    await db.execute(sql`INSERT INTO referral_links(owner_user_id, code, kind) VALUES (${owner.userId}, ${legacyCode}, 'referral')`)
    expect(await click(legacyCode, 'legacy')).toEqual({ accepted: false, codes: ['PROGRAM_LINK_UNAVAILABLE'] })
  })

  it('copies asynchronous receipt inputs before caller mutation', async () => {
    const link = await create('share', 'referral')
    const input = clickInput(link.code)
    const result = await db.transaction(async tx => {
      const pending = recordProgramClick(tx, input)
      input.code = 'BROKEN'
      input.visitorRef = anotherVisitor
      input.security.secFetch.secFetchMode = 'cors'
      input.security.settings.allowedCountries!.push('ZZ')
      return pending
    })
    expect(result.accepted).toBe(true)
    if (result.accepted) expect(await select(result.receiptId)).toMatchObject({ linkId: link.id })
  })

  it('preserves original legacy records and constraints across repeated migration', async () => {
    const membership = await enroll()
    const link = await create()
    const id = await receipt(link.code)
    await pushProgramsSchema(db)
    await pushProgramsSchema(db)
    expect(await enroll()).toEqual(membership)
    expect(await create()).toEqual(link)
    expect(await select(id)).toMatchObject({ receiptId: id })
    await expect(db.execute(sql`UPDATE referral_links SET program_key = NULL WHERE id = ${link.id}`)).rejects.toBeDefined()
    await expect(db.execute(sql`UPDATE affiliate_program_click SET expires_at = created_at WHERE id = ${id}`)).rejects.toBeDefined()
  })

  it('rolls back enrollment on consent persistence failure without leaking database details', async () => {
    await db.execute(sql`CREATE FUNCTION reject_program_terms() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private-fixture-db-detail'; END $$`)
    await db.execute(sql`CREATE TRIGGER reject_program_terms BEFORE INSERT ON affiliate_program_terms FOR EACH ROW EXECUTE FUNCTION reject_program_terms()`)
    try {
      await expect(enroll()).rejects.toMatchObject({ code: 'PROGRAM_INTEGRITY' })
      expect(await db.select().from(affiliateEnrollmentsTable)).toHaveLength(0)
    } finally {
      await db.execute(sql`DROP TRIGGER reject_program_terms ON affiliate_program_terms`)
      await db.execute(sql`DROP FUNCTION reject_program_terms()`)
    }
  })

  it('rejects unauthentic mutation transactions and keeps structural errors precise', async () => {
    await expect(enrollAffiliate(db as unknown as PostgresTransaction<ProgramsDbSchema>, owner, { accepted: true, termsVersion: 'v1' }))
      .rejects.toSatisfy(isTransactionCapabilityError)
    const error = new ProgramError('PROGRAM_INVALID_INPUT', 'termsVersion')
    expect(isProgramError(error)).toBe(true)
    expect(isProgramError({ name: error.name, code: error.code, httpStatus: error.httpStatus, message: error.message })).toBe(true)
    expect(isProgramError({ name: error.name, code: 'UNKNOWN', httpStatus: 422, message: 'bad' })).toBe(false)
    expect(isProgramError({ name: error.name, code: error.code, httpStatus: 200, message: 'bad' })).toBe(false)
    expect(isProgramError(null)).toBe(false)
    expect(isProgramError(new Error('private-fixture-db-detail'))).toBe(false)
  })
})
