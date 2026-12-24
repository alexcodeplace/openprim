/** A percentage in hundredths, as the table has it: `'12.5'` is 1250. Null for anything that isn't above 0, at most 100, and with at most two decimals. */
export function hundredths(percent: unknown): number | null {
  const [, whole, decimals = ''] = /^(\d{1,3})(?:\.(\d{1,2})0*)?$/.exec(typeof percent === 'number' || typeof percent === 'string' ? String(percent) : '') ?? []
  if (whole === undefined) return null
  const value = Number(whole + decimals.padEnd(2, '0'))
  return value > 0 && value <= 10_000 ? value : null
}
