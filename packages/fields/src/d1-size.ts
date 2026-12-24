/** How much goes in one JSON value of a query on D1. */
export const D1_JSON_BYTES = 1_000_000
/** D1 refuses a value or a row of more than 2,000,000 bytes. The rest is for the other columns. */
export const D1_ROW_BYTES = 1_950_000
/** A batch counts as one query of a request to D1, and has to end within 30 seconds. The rest is for statements of the app. */
export const D1_STATEMENTS = 900
/** Each read before a batch is a query of its own, and a request can have 1,000. */
export const D1_READS = 400

export const bytesOf = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).byteLength

/** Fills each part up to the limit. Something that is larger by itself gets a part of its own. */
export function byBytes<T>(items: readonly T[], limit: number): T[][] {
  const parts: T[][] = []
  let bytes = Infinity
  for (const item of items) {
    const size = bytesOf(item)
    if (bytes + size > limit) {
      parts.push([])
      bytes = 0
    }
    parts.at(-1)!.push(item)
    bytes += size
  }
  return parts
}
