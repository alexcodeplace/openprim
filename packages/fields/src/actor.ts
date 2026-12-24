import { FieldAuthorizationError } from './errors.js'

/** Who does something, and what they may do. What `@openprim/auth` gives you for a signed-in user fits as it is. */
export interface Actor {
  readonly userId: string
  /** Names of rights, such as `fields.edit`. Nobody has one until you give it. */
  readonly capabilities?: readonly string[] | { has(right: string): boolean }
}

export type FieldsRight = 'fields.edit' | 'fields.manage'

export function assertRight(actor: Actor, right: FieldsRight): void {
  const { capabilities = [] } = actor
  if (!('has' in capabilities ? capabilities.has(right) : capabilities.includes(right))) throw new FieldAuthorizationError(actor.userId, right)
}
