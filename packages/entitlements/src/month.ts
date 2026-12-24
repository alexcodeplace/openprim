/** The calendar month in UTC that this moment is in. */
export function monthOf(at: Date): { id: string; startsAt: Date; endsAt: Date } {
  const [year, month] = [at.getUTCFullYear(), at.getUTCMonth()]
  return { id: at.toISOString().slice(0, 7), startsAt: new Date(Date.UTC(year, month)), endsAt: new Date(Date.UTC(year, month + 1)) }
}
