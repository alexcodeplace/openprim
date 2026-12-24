/** `message` is for the person in front of it. What the server or the connection said is never in it. */
const TEXTS = {
  PROGRAM_BINDING_PROVIDER_MISSING: 'usePrograms needs a <ProgramProvider> around it.',
  PROGRAM_BINDING_INVALID_WIRE: "This doesn't look right. Please check what you entered, or try again later.",
  PROGRAM_BINDING_TRANSPORT: "That didn't work. Please check how it stands before you try again.",
  PROGRAM_BINDING_BUSY: 'The last step is still running. Please wait a moment.',
  PROGRAM_BINDING_INVALID_STATE: "This isn't possible right now. Please check how it stands first.",
}
export type ProgramBindingErrorCode = keyof typeof TEXTS
export class ProgramBindingError extends Error {
  override readonly name = 'ProgramBindingError'
  constructor(readonly code: ProgramBindingErrorCode) { super(TEXTS[code]) }
}
export function isProgramBindingError(value: unknown): value is ProgramBindingError {
  if (!value || typeof value !== 'object') return false
  const error = value as Record<string, unknown>
  return error.name === 'ProgramBindingError' && typeof error.code === 'string'
    && Object.hasOwn(TEXTS, error.code) && error.message === TEXTS[error.code as ProgramBindingErrorCode]
}
export function invalid(): never { throw new ProgramBindingError('PROGRAM_BINDING_INVALID_WIRE') }

/** The error is in `error`, too, so nobody has to catch it who does not wait. Whoever waits still gets it. */
export function handled<T>(work: Promise<T>): Promise<T> {
  work.catch(() => undefined)
  return work
}

/** The answer belongs to a screen or a person that is gone. There is nothing to say about it. */
export const stopped = (): DOMException => new DOMException('The answer came too late.', 'AbortError')
