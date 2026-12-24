import { and, asc, desc, eq, gt, isNotNull, or, sql } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { affiliateEnrollmentsTable, referralLinksTable } from '@openprim/affiliate/schema'
import { runConfiguredSecurityPipeline } from '@openprim/affiliate/security'
import { bytesToHex } from '../bytes-to-hex.js'
import { programClick, type ProgramsDbSchema } from './schema.js'
import { databaseNow, linkView, lockEligibleLink } from './rows.js'
import { ProgramError, safely } from './errors.js'
import * as validate from './validate.js'
import type { ProgramAttribution, ProgramClickResult, RecordProgramClickInput, ResolveProgramAttributionInput } from './types.js'

const encoder = new TextEncoder()
type ClickRow = typeof programClick.$inferSelect
async function digest(value: string): Promise<string> {
  return bytesToHex(await crypto.subtle.digest('SHA-256', encoder.encode(value)))
}
function unavailable(): ProgramClickResult { return { accepted: false, codes: ['PROGRAM_LINK_UNAVAILABLE'] } }
function accepted(row: ClickRow, requestHash: string): ProgramClickResult {
  if (row.requestHash !== requestHash) throw new ProgramError('PROGRAM_CONFLICT')
  if (!Array.isArray(row.codes) || row.codes.length > 64 || row.codes.some(code => typeof code !== 'string' || !/^[A-Z0-9_:-]{1,100}$/.test(code))) {
    throw new ProgramError('PROGRAM_INTEGRITY')
  }
  return { accepted: true, receiptId: row.id, expiresAt: new Date(row.expiresAt), codes: [...row.codes] }
}

export async function recordProgramClick<S extends ProgramsDbSchema>(
  tx: PostgresTransaction<S>, input: RecordProgramClickInput,
): Promise<ProgramClickResult> {
  getTransactionIdentity(tx)
  validate.object(input, 'input')
  if (typeof input.code !== 'string' || !validate.CODE.test(input.code)) return unavailable()
  const code = input.code
  const visitorRef = validate.visitor(input.visitorRef)
  const operationId = validate.identifier(input.operationId, 'operationId', 128)
  const windowSeconds = validate.integer(input.windowSeconds, 'windowSeconds', 31_536_000)
  const security = validate.security(input.security)
  return safely(async () => {
    const [visitorHash, requestHash] = await Promise.all([
      digest(visitorRef),
      digest(JSON.stringify([code, windowSeconds, security.ipHash, security.refererUrl, security.userAgent, security.country,
        security.secFetch.secFetchMode, security.secFetch.secFetchDest, security.secFetch.secFetchSite,
        security.settings.brandKeywordBlocklist, security.settings.disallowedRefererHosts,
        security.settings.allowedCountries, security.settings.couponDomains])),
    ])
    return tx.transaction(async inner => {
      const identity = and(eq(programClick.visitorHash, visitorHash), eq(programClick.operationId, operationId))
      const [existing] = await inner.select().from(programClick).where(identity)
      if (existing) return accepted(existing, requestHash)
      const [initial] = await inner.select().from(referralLinksTable)
        .where(and(eq(referralLinksTable.code, code), isNotNull(referralLinksTable.programKey)))
      if (!initial) return unavailable()
      const link = await lockEligibleLink(inner, initial)
      // The lock may have waited for another submission of this very receipt.
      const [replayed] = await inner.select().from(programClick).where(identity)
      if (replayed) return accepted(replayed, requestHash)
      if (!link) return unavailable()
      const verdict = runConfiguredSecurityPipeline(security)
      if (!verdict.setCookie) return { accepted: false, codes: [...verdict.codes] }
      const now = await databaseNow(inner)
      const expiresAt = new Date(now.getTime() + windowSeconds * 1000)
      const [created] = await inner.insert(programClick).values({ linkId: link.id,
        visitorHash, operationId, requestHash, ipHash: security.ipHash, createdAt: now, expiresAt, codes: [...new Set(verdict.codes)],
      }).onConflictDoNothing({ target: [programClick.visitorHash, programClick.operationId] }).returning()
      if (created) return accepted(created, requestHash)
      const [raced] = await inner.select().from(programClick).where(identity)
      if (!raced) throw new ProgramError('PROGRAM_INTEGRITY')
      return accepted(raced, requestHash)
    })
  })
}

export async function resolveProgramAttribution<S extends ProgramsDbSchema>(
  tx: PostgresTransaction<S>, input: ResolveProgramAttributionInput,
): Promise<ProgramAttribution | null> {
  getTransactionIdentity(tx)
  validate.object(input, 'input')
  const receiptId = validate.uuid(input.receiptId, 'receiptId')
  const visitorRef = validate.visitor(input.visitorRef)
  const programKey = validate.identifier(input.programKey, 'programKey', 64)
  const model = input.model
  if (model !== 'first-click' && model !== 'last-click') throw new ProgramError('PROGRAM_INVALID_INPUT', 'model')
  return safely(async () => {
    const visitorHash = await digest(visitorRef)
    return tx.transaction(async inner => {
      const now = await databaseNow(inner)
      const [anchor] = await inner.select({ click: programClick }).from(programClick)
        .innerJoin(referralLinksTable, eq(referralLinksTable.id, programClick.linkId))
        .where(and(eq(programClick.id, receiptId), eq(programClick.visitorHash, visitorHash),
          eq(referralLinksTable.programKey, programKey), gt(programClick.expiresAt, now)))
      if (!anchor) return null
      const order = model === 'first-click' ? asc : desc
      const [candidate] = await inner.select({ click: programClick, link: referralLinksTable }).from(programClick)
        .innerJoin(referralLinksTable, eq(referralLinksTable.id, programClick.linkId))
        .leftJoin(affiliateEnrollmentsTable, eq(affiliateEnrollmentsTable.userId, referralLinksTable.ownerUserId))
        .where(and(eq(programClick.visitorHash, visitorHash), eq(referralLinksTable.programKey, programKey),
          eq(referralLinksTable.active, true), gt(programClick.expiresAt, now),
          or(eq(referralLinksTable.kind, 'referral'), eq(affiliateEnrollmentsTable.status, 'active')),
          sql`(${programClick.createdAt}, ${programClick.id}) <= (${anchor.click.createdAt}, ${anchor.click.id}::uuid)`,
        )).orderBy(order(programClick.createdAt), order(programClick.id)).limit(1)
      if (!candidate) return null
      const locked = await lockEligibleLink(inner, candidate.link)
      if (!locked) return null
      const checkedAt = await databaseNow(inner)
      // Receipts are immutable through the API. Recheck both expiries after a lock wait.
      if (anchor.click.expiresAt <= checkedAt || candidate.click.expiresAt <= checkedAt) return null
      const link = linkView(locked)
      return { receiptId: candidate.click.id, linkId: link.id, programKey: link.programKey,
        kind: link.kind, beneficiaryUserId: link.ownerUserId, targetPath: link.targetPath,
        clickedAt: new Date(candidate.click.createdAt), expiresAt: new Date(candidate.click.expiresAt) }
    })
  })
}
