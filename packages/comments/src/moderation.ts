import { CommentModerationError } from './errors.js'
import { CLASSIFY_TIMEOUT_MS, runModeration, type CommentModerationControl } from './moderation-control.js'
import type { CommentAuthor, CommentStatus, CommentTarget } from './types.js'

type ModeratableStatus = Extract<CommentStatus, 'published' | 'pending' | 'spam'>
type ClassificationInput = { body: string; author: CommentAuthor; target: CommentTarget }
const statuses: ReadonlySet<string> = new Set(['published', 'pending', 'spam'])

/** Reads a comment and says what should happen to it: your own rules, or `decisionModerator`. It has 10 seconds. */
export interface CommentModerator {
  classify(c: ClassificationInput, control?: CommentModerationControl):
    Promise<{ status: ModeratableStatus; reason?: string }>
}

/** A classifier cannot mutate the metadata that is later persisted or compared. */
function classificationInput(value: ClassificationInput): ClassificationInput {
  return Object.freeze({ body: value.body, author: Object.freeze({ ...value.author }), target: Object.freeze({ ...value.target }) })
}

/** Asks the moderator. An answer that is late or not one of the three is an error, and its text never says what the moderator said. */
export async function classify(moderator: CommentModerator, input: ClassificationInput): Promise<ModeratableStatus> {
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
