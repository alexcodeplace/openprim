import { can, PermissionDeniedError, type Actor } from '@openprim/util/actor'
import type { CommentAuthor } from './types.js'

export const mayModerate = (actor: Actor | null): boolean => actor !== null && can(actor, 'comments.moderate')

export function assertMayModerate(actor: Actor | null): void {
  if (!mayModerate(actor)) throw new PermissionDeniedError('comments.moderate')
}

/** The person who wrote it, and moderators. Nobody can prove to be a guest. */
export function assertMayChange(actor: Actor | null, author: CommentAuthor): void {
  if (author.kind === 'user' && actor?.userId === author.userId) return
  assertMayModerate(actor)
}
