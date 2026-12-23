/** Headers or tags as pairs. One that is undefined is left out, as if it was not there. */
export function pairs(record: Record<string, string> | undefined): [string, string][] {
  return Object.entries(record ?? {}).filter(([, value]) => value !== undefined)
}
