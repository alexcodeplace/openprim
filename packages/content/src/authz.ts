import { can, type Actor } from '@openprim/util/actor'
import type { ContentEntry } from './model.js'
import type { ContentTypeCapabilities, ResolvedContentType } from './registry.js'
import type { ResolvedContentStatus } from './status.js'

/** Who is not signed in. */
export const visitor: Actor = Object.freeze({ userId: '', capabilities: [] })

export type ContentAuthorizationOperation =
  | 'manageType'
  | 'migrateTypeDefinition'
  | 'manageTerms'
  | 'create'
  | 'read'
  | 'readProtected'
  | 'edit'
  | 'publish'
  | 'delete'

export interface ContentAuthorizationInput {
  readonly actor: Actor
  readonly type: ResolvedContentType
  readonly operation: ContentAuthorizationOperation
  readonly entry?: Pick<ContentEntry, 'id' | 'author' | 'status' | 'visibility'>
  readonly status?: ResolvedContentStatus
}

export class ContentAuthorizationError extends Error {
  get publicError() { return { code: 'CONTENT_FORBIDDEN', status: 403 } }
  override readonly name = 'ContentAuthorizationError'
  constructor(
    readonly operation: ContentAuthorizationOperation,
    readonly userId: string,
    readonly detail: string,
  ) {
    super(`content authorization denied: ${operation} by ${userId} — ${detail}`)
  }
}

function requireEntryStatus(input: ContentAuthorizationInput): ResolvedContentStatus | undefined {
  if (!input.entry) return input.status
  if (!input.status || input.status.key !== input.entry.status) {
    throw new ContentAuthorizationError(input.operation, input.actor.userId, 'entry status metadata is missing or mismatched')
  }
  return input.status
}

/**
 * Normative capability-key resolution from the complete content-type contract.
 * Returned keys are conjunctive; callers must never select their own ownership/status branches.
 */
export function resolveRequiredContentCapabilities(
  input: ContentAuthorizationInput,
): readonly (keyof ContentTypeCapabilities)[] {
  const status = requireEntryStatus(input)
  const capabilities: (keyof ContentTypeCapabilities)[] = []
  const own = input.entry?.author === input.actor.userId

  switch (input.operation) {
    case 'manageType':
      capabilities.push('manageType')
      break
    case 'migrateTypeDefinition':
      capabilities.push('manageType', 'migrateAll')
      break
    case 'manageTerms':
      capabilities.push('manageTerms')
      if (input.entry) capabilities.push(own ? 'editOwn' : 'editOthers')
      break
    case 'create':
      capabilities.push('create')
      break
    case 'read':
    case 'readProtected':
      capabilities.push('read')
      if (input.entry?.visibility === 'private') capabilities.push('readPrivate')
      if (input.entry && status && !isPublishedStatus(status)) {
        const editsAll = can(input.actor, input.type.capabilities.editOthers)
        capabilities.push(own && !editsAll ? 'editOwn' : 'editOthers')
      }
      if (input.operation === 'readProtected') capabilities.push('readProtected')
      break
    case 'edit':
      if (!input.entry) throw new ContentAuthorizationError(input.operation, input.actor.userId, 'edit requires exact entry metadata')
      capabilities.push(own ? 'editOwn' : 'editOthers')
      if (input.entry.visibility === 'private') capabilities.push('editPrivate')
      if (status?.published) capabilities.push('editPublished')
      break
    case 'publish':
      if (!input.entry) throw new ContentAuthorizationError(input.operation, input.actor.userId, 'publish requires exact entry metadata')
      capabilities.push(own ? 'editOwn' : 'editOthers')
      if (input.entry.visibility === 'private') capabilities.push('editPrivate')
      if (status?.published) capabilities.push('editPublished')
      capabilities.push('publish')
      break
    case 'delete':
      if (!input.entry) throw new ContentAuthorizationError(input.operation, input.actor.userId, 'delete requires exact entry metadata')
      capabilities.push(own ? 'deleteOwn' : 'deleteOthers')
      if (input.entry.visibility === 'private') capabilities.push('deletePrivate')
      if (status?.published) capabilities.push('deletePublished')
      break
  }
  return Object.freeze([...new Set(capabilities)])
}

/** Entries in any other status are only for the people who may edit them. */
export function isPublishedStatus(status: Pick<ResolvedContentStatus, 'published' | 'internal'>): boolean {
  return status.published && !status.internal
}

/** Members-only entries are for members, their author and people who edit others' entries. */
function mayReadMembersEntry({ actor, type, entry }: ContentAuthorizationInput): boolean {
  if (can(actor, 'content.members')) return true
  const holds = (key: keyof ContentTypeCapabilities) => can(actor, type.capabilities[key])
  return holds('editOthers') || (entry?.author === actor.userId && holds('editOwn'))
}

/** What a visitor may open: published, public, and of a type that has addresses. Nobody needs a right for it. */
export function isOpenToAll(type: ResolvedContentType, status: ResolvedContentStatus | undefined, entry: Pick<ContentEntry, 'status' | 'visibility'>): boolean {
  return type.active && type.publiclyQueryable && status !== undefined && status.key === entry.status
    && isPublishedStatus(status) && status.publiclyQueryable && entry.visibility === 'public'
}

export function authorizeContentAction(input: ContentAuthorizationInput): void {
  if (input.operation === 'read' && input.entry && isOpenToAll(input.type, input.status, input.entry)) return
  if ((input.operation === 'read' || input.operation === 'readProtected') && input.entry?.visibility === 'members' && !mayReadMembersEntry(input)) {
    throw new ContentAuthorizationError(input.operation, input.actor.userId, 'membership is required')
  }
  const required = resolveRequiredContentCapabilities(input)
  for (const capabilityKey of required) {
    const mapped = input.type.capabilities[capabilityKey]
    if (typeof mapped !== 'string' || mapped.length === 0 || !can(input.actor, mapped)) {
      throw new ContentAuthorizationError(input.operation, input.actor.userId, `missing required capability ${capabilityKey}`)
    }
  }
}
