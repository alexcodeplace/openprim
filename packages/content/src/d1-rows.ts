import { sql, type SQL } from 'drizzle-orm'

const encoder = new TextEncoder()
export const bytesOf = (value: unknown): number => encoder.encode(JSON.stringify(value)).byteLength
/** D1 refuses a value and a row of more than 2,000,000 bytes. The rest is for the other columns. */
export const D1_ROW_BYTES = 1_950_000
const PART_BYTES = 1_000_000

/** Many rows as one value of a statement, because a statement of D1 takes at most a hundred. */
export interface RowsPart { readonly json: string; readonly count: number }

/** Takes rows together as long as a part has room. A longer row gets a part of its own. */
export function partsOf(rows: readonly unknown[]): readonly RowsPart[] {
  const parts: RowsPart[] = []
  let texts: string[] = [], bytes = 0
  const close = () => {
    if (texts.length > 0) parts.push({ json: `[${texts.join(',')}]`, count: texts.length })
    texts = []
    bytes = 0
  }
  for (const row of rows) {
    const size = bytesOf(row) + 1
    if (bytes + size > PART_BYTES) close()
    texts.push(JSON.stringify(row))
    bytes += size
  }
  close()
  return parts
}

/** As many of the first ones as one row of D1 takes, and always at least one. */
export function fittingRow<Item>(items: readonly Item[]): readonly Item[] {
  let bytes = 0
  const end = items.findIndex((item, index) => { bytes += bytesOf(item) + 1; return index > 0 && bytes > D1_ROW_BYTES - 1_000 })
  return end < 0 ? items : items.slice(0, end)
}

/** Neighbours of one kind together, so that the order stays. */
export function runsOf<Item>(items: readonly Item[], kindOf: (item: Item) => unknown): readonly (readonly Item[])[] {
  const runs: Item[][] = []
  for (const item of items) {
    const run = runs.at(-1)
    if (run && kindOf(run[0]!) === kindOf(item)) run.push(item)
    else runs.push([item])
  }
  return runs
}

type Row = readonly (string | number | boolean | null)[]
/** A statement for many rows, and how many it has to change. */
export interface RowsStatement { readonly query: SQL; readonly count: number }
const given = (index: number) => sql.raw(`json_extract(given.value, '$[${index}]')`)

/** Each row has its values in the order of the columns. */
export const insertRows = (table: string, columns: readonly string[], rows: readonly Row[]): readonly RowsStatement[] => partsOf(rows).map(({ json, count }) => ({
  count, query: sql`INSERT INTO ${sql.identifier(table)} (${sql.join(columns.map((name) => sql.identifier(name)), sql`, `)})
    SELECT ${sql.join(columns.map((_, index) => given(index)), sql`, `)} FROM json_each(${json}) AS given ORDER BY given.key`,
}))

/** The first column is the id, which finds the row. `where` has the name of the table in front of its columns. */
export const updateRows = (table: string, columns: readonly string[], rows: readonly Row[], where: SQL): readonly RowsStatement[] => partsOf(rows).map(({ json, count }) => ({
  count, query: sql`UPDATE ${sql.identifier(table)} SET ${sql.join(columns.slice(1).map((name, index) => sql`${sql.identifier(name)} = ${given(index + 1)}`), sql`, `)}
    FROM json_each(${json}) AS given WHERE ${sql.identifier(table)}.${sql.identifier(columns[0]!)} = ${given(0)} AND ${where}`,
}))

export const deleteRows = (table: string, column: string, values: readonly string[], where: SQL = sql`TRUE`): readonly RowsStatement[] => partsOf(values).map(({ json, count }) => ({
  count, query: sql`DELETE FROM ${sql.identifier(table)} WHERE ${sql.identifier(column)} IN (SELECT value FROM json_each(${json})) AND ${where}`,
}))
