import { isValidTimezone } from '@openprim/util/timezone'
import { VisitsValidationError } from './errors.js'

/** Tells the day of a moment in this time zone, such as `2026-12-24`. */
export function dayIn(timeZone: string): (time: Date | number) => string {
  if (!isValidTimezone(timeZone)) throw new VisitsValidationError('timeZone', 'has to be a time zone such as Europe/Berlin')
  // This language writes a date in the order that sorts. `civilDateInZone` of util makes a new format each time, and the counter asks for every view.
  const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  return (time) => format.format(time)
}

export const daysBefore = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10)

/** Whether there is such a day: `2026-02-30` is none. */
export const isDay = (text: string): boolean =>
  /^\d{4}-\d\d-\d\d$/.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) && daysBefore(text, 0) === text
