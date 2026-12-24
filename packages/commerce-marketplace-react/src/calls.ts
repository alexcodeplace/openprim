/** The answer belongs to a screen or a person that is gone. There is nothing to say about it. */
export const stopped = (): DOMException => new DOMException('The answer came too late.', 'AbortError')
