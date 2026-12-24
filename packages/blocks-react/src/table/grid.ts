import { tableRows, type TableCell, type TablePart, type TableRow } from '@openprim/blocks/table'
import type { Attributes } from '@openprim/blocks'

/* The rows of a saved table can be of any length, and a joined cell can reach out of them. In the editor every cell has its
   place, and the places are all taken. Otherwise the table would be repaired there, and be another one than the saved one. */

export const PARTS = ['head', 'body', 'foot'] as const satisfies readonly TablePart[]

export interface GridCell {
  readonly cell: TableCell
  /** The column it starts in. */
  readonly left: number
  readonly colspan: number
  readonly rowspan: number
  /** Nothing is saved here, because the row is a short one. */
  readonly isMissing?: true
}

export interface GridRow {
  readonly part: TablePart
  readonly cells: readonly GridCell[]
}

/** A browser joins no more columns than this, and no more rows than that. */
const MOST_COLUMNS = 1000
const MOST_ROWS = 65_534
/** With more places than this, nobody can work in a table. A few joined cells are enough to ask for millions. */
const MOST_PLACES = 100_000

export const isTooLarge = (rows: number, columns: number): boolean => columns > MOST_COLUMNS || rows * columns > MOST_PLACES

const count = (span: string | undefined, most: number): number => (span && /^\d+$/.test(span) ? Math.min(Number(span), most) : 1)

/** Gives every cell a place, as a browser does it. `taken` says for each row which columns have one. `null` when they take too many. */
function place(rows: readonly TableRow[]) {
  const taken: boolean[][] = rows.map(() => [])
  const placed: GridCell[][] = rows.map(() => [])
  let places = 0
  for (const [row, { cells }] of rows.entries()) {
    let left = 0
    for (const cell of cells) {
      while (taken[row]![left]) left += 1
      // It ends with its part of the table, and 0 means all of that.
      const rowspan = Math.min(count(cell.rowspan, MOST_ROWS) || MOST_ROWS, rows.length - row)
      const wanted = count(cell.colspan, MOST_COLUMNS)
      let colspan = 1
      while (colspan < wanted && !taken[row]![left + colspan]) colspan += 1
      places += colspan * rowspan
      if (places > MOST_PLACES) return null
      for (let down = 0; down < rowspan; down += 1) for (let at = left; at < left + colspan; at += 1) taken[row + down]![at] = true
      placed[row]!.push({ cell, left, colspan, rowspan })
      left += colspan
    }
  }
  return rows.map((_, row) => ({ placed: placed[row]!, taken: taken[row]! }))
}

/** All rows of a table, with an empty cell wherever one is missing. `null` when the table is too large. */
export function gridOf(values: Attributes): readonly GridRow[] | null {
  const rows: { readonly part: TablePart; readonly placed: readonly GridCell[]; readonly taken: readonly boolean[] }[] = []
  // A column in which no cell starts cannot be seen.
  let width = 1
  for (const part of PARTS) {
    const placed = place(tableRows(values, part))
    if (!placed) return null
    for (const row of placed) {
      rows.push({ part, ...row })
      for (const { left } of row.placed) width = Math.max(width, left + 1)
    }
  }
  if (isTooLarge(rows.length, width)) return null
  return rows.map(({ part, placed, taken }) => ({
    part,
    cells: [
      ...placed.map((one) => ({ ...one, colspan: Math.min(one.colspan, width - one.left) })),
      ...Array.from({ length: width }, (_, left) => left).filter((left) => !taken[left])
        .map((left) => ({ cell: { content: '', tag: part === 'head' ? 'th' : 'td' } as const, left, colspan: 1, rowspan: 1, isMissing: true as const })),
    ],
  }))
}

/** The contents by row and column. A joined cell has its own at its start. Nothing when the table is too large. */
export function contentsOf(values: Attributes): readonly (readonly string[])[] {
  const rows = gridOf(values) ?? []
  const width = rows.reduce((most, { cells }) => cells.reduce((widest, { left }) => Math.max(widest, left + 1), most), 0)
  return rows.map(({ cells }) => {
    const line = Array.from({ length: width }, () => '')
    for (const { cell, left } of cells) line[left] = cell.content
    return line
  })
}
