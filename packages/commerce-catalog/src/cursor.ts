const CURSOR = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i

/** Where the next page starts: after this row. */
export const cursorAfter = (last: { createdAt: Date; id: string }): string => `${last.createdAt.toISOString()}|${last.id}`

/** The row that a page starts after. Null for a text that `cursorAfter` didn't make. */
export function readCursor(cursor: unknown): { createdAt: Date; id: string } | null {
  const [, time, id] = CURSOR.exec(typeof cursor === 'string' ? cursor : '') ?? []
  const createdAt = new Date(time ?? '')
  return id === undefined || Number.isNaN(createdAt.getTime()) ? null : { createdAt, id }
}
