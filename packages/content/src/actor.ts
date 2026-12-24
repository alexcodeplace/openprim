import { ContentAuthorizationError, type ContentPrincipal } from './authz.js'

/** Who does something, and what they may do. What `@openprim/auth` gives you for a signed-in user fits as it is. */
export interface Actor {
  readonly userId: string
  /** Names of rights, such as `post.publish`. Nobody has one until you give it. */
  readonly capabilities?: readonly string[] | { has(right: string): boolean }
  /** Only when several customers share one database and their `operationId`s could be the same. */
  readonly tenantId?: string
}

/**
 * The rights that are not of one content type: `content.members` reads entries for members, `content.manageTerms` changes categories
 * and tags, `content.export` reads everything, and `content.import` writes it.
 */
export type ContentRight = 'content.members' | 'content.manageTerms' | 'content.export' | 'content.import'

export function may({ capabilities = [] }: Actor, right: string): boolean {
  return 'has' in capabilities ? capabilities.has(right) : capabilities.includes(right)
}

export function assertRight(actor: Actor, right: ContentRight): void {
  if (!actor || !may(actor, right)) throw new ContentAuthorizationError(right, actor?.userId ?? '', 'needs this right')
}

/** `null` is a visitor, who has no rights. */
export function principalOf(actor: Actor | null): ContentPrincipal {
  const has = (right: string) => actor !== null && may(actor, right)
  return { id: actor?.userId ?? '', capabilities: { has } as ReadonlySet<string>, member: has('content.members'), tenantId: actor?.tenantId }
}
