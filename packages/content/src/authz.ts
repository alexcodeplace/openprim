import type { ContentEntry } from './model.js'
import type { ContentTypeCapabilities, ResolvedContentType } from './registry.js'
import type { ResolvedContentStatus } from './status.js'

/** Canonical content principal shared by definitions, entries, queries, routes and headless runtime. */
export interface ContentPrincipal {
  readonly id: string
  readonly capabilities: ReadonlySet<string>
  readonly member?: boolean
  readonly system?: boolean
  /** Optional host scope used only for idempotency identity; never interpreted as a public tenant column. */
  readonly tenantId?: string
}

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
  readonly principal: ContentPrincipal
  readonly type: ResolvedContentType
  readonly operation: ContentAuthorizationOperation
  readonly entry?: Pick<ContentEntry, 'id' | 'author' | 'status' | 'visibility'>
  readonly status?: ResolvedContentStatus
}

export class ContentAuthorizationError extends Error {
  override readonly name = 'ContentAuthorizationError'
  constructor(
    readonly operation: ContentAuthorizationOperation,
    readonly principalId: string,
    readonly detail: string,
  ) {
    super(`content authorization denied: ${operation} by ${principalId} — ${detail}`)
  }
}

function requireEntryStatus(input: ContentAuthorizationInput): ResolvedContentStatus | undefined {
  if (!input.entry) return input.status
  if (!input.status || input.status.key !== input.entry.status) {
    throw new ContentAuthorizationError(input.operation, input.principal.id, 'entry status metadata is missing or mismatched')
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
  const own = input.entry?.author === input.principal.id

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
        const editsAll = input.principal.capabilities.has(input.type.capabilities.editOthers)
        capabilities.push(own && !editsAll ? 'editOwn' : 'editOthers')
      }
      if (input.operation === 'readProtected') capabilities.push('readProtected')
      break
    case 'edit':
      if (!input.entry) throw new ContentAuthorizationError(input.operation, input.principal.id, 'edit requires exact entry metadata')
      capabilities.push(own ? 'editOwn' : 'editOthers')
      if (input.entry.visibility === 'private') capabilities.push('editPrivate')
      if (status?.published) capabilities.push('editPublished')
      break
    case 'publish':
      if (!input.entry) throw new ContentAuthorizationError(input.operation, input.principal.id, 'publish requires exact entry metadata')
      capabilities.push(own ? 'editOwn' : 'editOthers')
      if (input.entry.visibility === 'private') capabilities.push('editPrivate')
      if (status?.published) capabilities.push('editPublished')
      capabilities.push('publish')
      break
    case 'delete':
      if (!input.entry) throw new ContentAuthorizationError(input.operation, input.principal.id, 'delete requires exact entry metadata')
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
function mayReadMembersEntry({ principal, type, entry }: ContentAuthorizationInput): boolean {
  if (principal.member === true || principal.system === true) return true
  const holds = (key: keyof ContentTypeCapabilities) => principal.capabilities.has(type.capabilities[key])
  return holds('editOthers') || (entry?.author === principal.id && holds('editOwn'))
}

export function authorizeContentAction(input: ContentAuthorizationInput): void {
  if ((input.operation === 'read' || input.operation === 'readProtected') && input.entry?.visibility === 'members' && !mayReadMembersEntry(input)) {
    throw new ContentAuthorizationError(input.operation, input.principal.id, 'membership is required')
  }
  const required = resolveRequiredContentCapabilities(input)
  for (const capabilityKey of required) {
    const mapped = input.type.capabilities[capabilityKey]
    if (typeof mapped !== 'string' || mapped.length === 0 || !input.principal.capabilities.has(mapped)) {
      throw new ContentAuthorizationError(input.operation, input.principal.id, `missing required capability ${capabilityKey}`)
    }
  }
}

/**
 * Legacy compatibility shape retained only for old internal pre-T4 stores while callers migrate.
 * It is intentionally not the canonical public authorization seam.
 */
export type Actor = {
  id: string
  canEditAny?: boolean
  canPublish?: boolean
  canViewMembers?: boolean
  canManageTaxonomy?: boolean
}
export type ContentAction = 'read' | 'create' | 'update' | 'publish' | 'schedule' | 'unpublish' | 'remove' | 'trash' | 'restore'
export class ContentAuthzError extends Error {
  override readonly name = 'ContentAuthzError'
  constructor(readonly action: ContentAction, readonly actorId: string, readonly detail: string, readonly entryId?: string) {
    super(`content authz denied: ${action} by ${actorId} — ${detail}`)
  }
}
export function assertCanModify(actor: Actor, action: ContentAction, ownerAuthor: string, entryId: string): void {
  if (actor.canEditAny || ownerAuthor === actor.id) return
  throw new ContentAuthzError(action, actor.id, 'actor is not the author and lacks canEditAny', entryId)
}
export function assertCanPublish(actor: Actor, action: ContentAction, entryId: string): void {
  if (!actor.canPublish) throw new ContentAuthzError(action, actor.id, 'actor lacks canPublish', entryId)
}
export function assertCanManageTaxonomy(actor: Actor): void {
  if (!actor.canManageTaxonomy) throw new ContentAuthzError('update', actor.id, 'actor lacks canManageTaxonomy')
}
