import { and, desc, eq, isNotNull, sql } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction, type Querier } from '@openprim/db'
import { referralLinksTable } from '@openprim/affiliate/schema'
import { ProgramError, safely } from './errors.js'
import type { ProgramsDbSchema } from './schema.js'
import { databaseNow, linkView, lockEnrollment, type LinkRow } from './rows.js'
import * as validate from './validate.js'
import type { Actor } from '@openprim/util/actor'
import type { CreateProgramLinkInput, ListProgramLinksInput, ProgramLink, ProgramLinkPage, SetProgramLinkActiveInput } from './types.js'

function replay(row: LinkRow, input: CreateProgramLinkInput): ProgramLink {
  if (row.programKey !== input.programKey || row.kind !== input.kind || row.targetPath !== input.targetPath) throw new ProgramError('PROGRAM_CONFLICT')
  return linkView(row)
}
export async function createProgramLink<S extends ProgramsDbSchema>(
  tx: PostgresTransaction<S>, requester: Actor, input: CreateProgramLinkInput,
): Promise<ProgramLink> {
  getTransactionIdentity(tx)
  const actor = validate.person(requester)
  validate.object(input, 'input')
  const copied: CreateProgramLinkInput = { operationId: validate.identifier(input.operationId, 'operationId', 128),
    programKey: validate.identifier(input.programKey, 'programKey', 64), kind: validate.kind(input.kind), targetPath: validate.target(input.targetPath) }
  return safely(() => tx.transaction(async inner => {
    const source = and(eq(referralLinksTable.ownerUserId, actor.userId), eq(referralLinksTable.operationId, copied.operationId))
    const [existing] = await inner.select().from(referralLinksTable).where(source)
    if (existing) return replay(existing, copied)
    if (copied.kind === 'affiliate') {
      const membership = await lockEnrollment(inner, actor.userId)
      const [raced] = await inner.select().from(referralLinksTable).where(source)
      if (raced) return replay(raced, copied)
      if (!membership || membership.status !== 'active') throw new ProgramError('PROGRAM_INACTIVE')
    }
    const [created] = await inner.insert(referralLinksTable).values({ ownerUserId: actor.userId,
      ...copied, code: crypto.randomUUID().replaceAll('-', '').toUpperCase(), active: true, createdAt: await databaseNow(inner),
    }).onConflictDoNothing({ target: [referralLinksTable.ownerUserId, referralLinksTable.operationId] }).returning()
    if (created) return linkView(created)
    const [raced] = await inner.select().from(referralLinksTable).where(source)
    if (!raced) throw new ProgramError('PROGRAM_INTEGRITY')
    return replay(raced, copied)
  }))
}

/** What an administrator switched off stays off until an administrator switches it on. The owner gets `PROGRAM_FORBIDDEN` until then. */
export async function setProgramLinkActive<S extends ProgramsDbSchema>(
  tx: PostgresTransaction<S>, requester: Actor, input: SetProgramLinkActiveInput,
): Promise<ProgramLink> {
  getTransactionIdentity(tx)
  const actor = validate.actor(requester)
  validate.object(input, 'input')
  const linkId = validate.uuid(input.linkId, 'linkId'), active = validate.boolean(input.active, 'active')
  return safely(() => tx.transaction(async inner => {
    const owner = actor.isAdmin ? undefined : eq(referralLinksTable.ownerUserId, actor.userId)
    const scoped = and(eq(referralLinksTable.id, linkId), owner, isNotNull(referralLinksTable.programKey))
    const [initial] = await inner.select().from(referralLinksTable).where(scoped)
    if (!initial) throw new ProgramError('PROGRAM_NOT_FOUND')
    if (active && initial.kind === 'affiliate') {
      const enrollment = await lockEnrollment(inner, initial.ownerUserId)
      if (!enrollment || enrollment.status !== 'active') throw new ProgramError('PROGRAM_INACTIVE')
    }
    const [locked] = await inner.select().from(referralLinksTable).where(scoped).for('update')
    if (!locked) throw new ProgramError('PROGRAM_NOT_FOUND')
    if (locked.ownerUserId !== initial.ownerUserId || locked.kind !== initial.kind) throw new ProgramError('PROGRAM_INTEGRITY')
    if (active && !actor.isAdmin && locked.disabledByAdminAt !== null) throw new ProgramError('PROGRAM_FORBIDDEN')
    const byAdmin = actor.isAdmin ? { disabledByAdminAt: active ? null : locked.disabledByAdminAt ?? await databaseNow(inner) } : {}
    const [updated] = await inner.update(referralLinksTable).set({ active, ...byAdmin }).where(scoped).returning()
    if (!updated) throw new ProgramError('PROGRAM_INTEGRITY')
    return linkView(updated)
  }))
}

export async function listProgramLinks<S extends ProgramsDbSchema>(
  q: Querier<S>, requester: Actor, input: ListProgramLinksInput,
): Promise<ProgramLinkPage> {
  const actor = validate.actor(requester)
  validate.object(input, 'input')
  const ownerId = validate.uuid(input.ownerUserId, 'ownerUserId')
  if (!actor.isAdmin && actor.userId !== ownerId) throw new ProgramError('PROGRAM_NOT_FOUND')
  const programKey = input.programKey === undefined ? undefined : validate.identifier(input.programKey, 'programKey', 64)
  const limit = validate.integer(input.limit, 'limit', 100)
  let cursor: { createdAt: Date; id: string } | undefined
  if (input.cursor !== undefined) {
    validate.object(input.cursor, 'cursor')
    cursor = { createdAt: validate.date(input.cursor.createdAt, 'cursor.createdAt'), id: validate.uuid(input.cursor.id, 'cursor.id') }
  }
  return safely(async () => {
    const rows = await q.select().from(referralLinksTable).where(and(
      eq(referralLinksTable.ownerUserId, ownerId), isNotNull(referralLinksTable.programKey),
      programKey === undefined ? undefined : eq(referralLinksTable.programKey, programKey),
      cursor === undefined ? undefined : sql`(${referralLinksTable.createdAt}, ${referralLinksTable.id}) < (${cursor.createdAt}, ${cursor.id}::uuid)`,
    )).orderBy(desc(referralLinksTable.createdAt), desc(referralLinksTable.id)).limit(limit + 1)
    const items = rows.slice(0, limit).map(linkView)
    const last = items.at(-1)
    return { items, nextCursor: rows.length > limit && last ? { createdAt: new Date(last.createdAt), id: last.id } : null }
  })
}
