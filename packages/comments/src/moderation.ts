import { assertCanPostAs } from './authz.js'
import { CommentModerationError, CommentNotFoundError } from './errors.js'
import { normalizeCommentInput } from './model.js'
import { CLASSIFY_TIMEOUT_MS, runModeration, type CommentModerationControl } from './moderation-control.js'
import { applyModeratedStatus, assertSanitize, getById, insertComment, loadModerationSnapshot } from './store.js'
import type { CommentsDb } from './schema.js'
import type { Actor, Comment, CommentAuthor, CommentInput, CommentStatus, CommentTarget, Sanitize, StoreOpts } from './types.js'

export {
  CommentAuthzError, CommentModerationError, CommentModerationConflictError, CommentNotFoundError,
  CommentSanitizationError, isCommentError,
} from './errors.js'
export { CLASSIFY_TIMEOUT_MS, type CommentModerationControl } from './moderation-control.js'

type ModeratableStatus = Extract<CommentStatus, 'published' | 'pending' | 'spam'>
type ClassificationInput = { body: string; author: CommentAuthor; target: CommentTarget }
const statuses: ReadonlySet<string> = new Set(['published', 'pending', 'spam'])

export interface CommentModerator {
  classify(c: ClassificationInput, control?: CommentModerationControl):
    Promise<{ status: ModeratableStatus; reason?: string }>
}

/** A classifier cannot mutate the metadata that is later persisted or compared. */
function classificationInput(value: ClassificationInput): ClassificationInput {
  return Object.freeze({ body: value.body, author: Object.freeze({ ...value.author }), target: Object.freeze({ ...value.target }) })
}

async function classify(moderator: CommentModerator, input: ClassificationInput): Promise<ModeratableStatus> {
  try {
    const verdict: unknown = await runModeration(CLASSIFY_TIMEOUT_MS, undefined,
      control => moderator.classify(classificationInput(input), control))
    const descriptor = typeof verdict === 'object' && verdict !== null ? Object.getOwnPropertyDescriptor(verdict, 'status') : undefined
    if (!descriptor || !('value' in descriptor) || typeof descriptor.value !== 'string' || !statuses.has(descriptor.value)) {
      throw new CommentModerationError('invalid classification verdict')
    }
    return descriptor.value as ModeratableStatus
  } catch {
    // Never echo provider errors, reasons, untrusted verdicts or raw input in public diagnostics.
    throw new CommentModerationError('classification failed')
  }
}

/** Post using a distinct trusted classifier authority; any classifier failure holds for review. */
export async function postModerated(
  db: CommentsDb, input: CommentInput, actor: Actor | null,
  sanitize: Sanitize, moderator: CommentModerator, opts?: StoreOpts,
): Promise<Comment> {
  assertSanitize(sanitize, 'postModerated')
  const normalized = normalizeCommentInput(input)
  assertCanPostAs(actor, normalized.author)
  let status: ModeratableStatus
  try { status = await classify(moderator, normalized) }
  catch {
    console.warn({ event: 'comment_moderation_failed', code: 'COMMENT_MODERATION' })
    status = 'pending'
  }
  const ref = await insertComment(db, normalized, status, sanitize, opts)
  const comment = await getById(db, ref.id, { id: actor?.id ?? 'system', canModerate: true })
  if (!comment) throw new CommentNotFoundError(`id=${ref.id}`)
  return comment
}

/** Reclassify only the reviewed snapshot; failures and concurrent changes never overwrite a row. */
export async function moderate(
  db: CommentsDb, id: string, moderator: CommentModerator, actor: Actor, opts?: StoreOpts,
): Promise<Comment> {
  const snapshot = await loadModerationSnapshot(db, id, actor, opts)
  const status = await classify(moderator, snapshot.comment)
  return applyModeratedStatus(db, snapshot.row, status, actor, opts)
}
