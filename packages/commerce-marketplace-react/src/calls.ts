/** The error is in `error`, too, so nobody has to catch it who does not wait. Whoever waits still gets it. */
export function handled<T>(work: Promise<T>): Promise<T> {
  work.catch(() => undefined)
  return work
}

/** The answer belongs to a screen or a person that is gone. There is nothing to say about it. */
export const stopped = (): DOMException => new DOMException('The answer came too late.', 'AbortError')
