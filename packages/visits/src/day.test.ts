import { expect, it } from 'vitest'
import { dayIn, daysBefore, isDay } from './day.js'
import { VisitsValidationError } from './errors.js'

it.each([
  ['UTC', '2026-12-24T23:59:59.999Z', '2026-12-24'],
  ['Pacific/Auckland', '2026-12-24T10:59:59.999Z', '2026-12-24'],
  ['Pacific/Auckland', '2026-12-24T11:00:00.000Z', '2026-12-25'],
  ['America/New_York', '2026-12-25T04:59:59.999Z', '2026-12-24'],
  // The clocks go back on this day, so it has 25 hours.
  ['Europe/Berlin', '2026-10-24T22:00:00.000Z', '2026-10-25'],
  ['Europe/Berlin', '2026-10-25T22:59:59.999Z', '2026-10-25'],
  ['Europe/Berlin', '2026-10-25T23:00:00.000Z', '2026-10-26'],
])('in %s, %s is on %s', (timeZone, time, day) => {
  expect(dayIn(timeZone)(new Date(time))).toBe(day)
})

it('refuses a time zone that is none', () => {
  for (const timeZone of ['', 'Mars/Base', undefined as unknown as string]) expect(() => dayIn(timeZone)).toThrow(VisitsValidationError)
})

it('counts days back over the end of a month and a year', () => {
  expect([daysBefore('2028-03-01', 1), daysBefore('2027-01-01', 1), daysBefore('2026-12-24', 0)]).toEqual(['2028-02-29', '2026-12-31', '2026-12-24'])
})

it('knows a day from other text', () => {
  expect(isDay('2028-02-29')).toBe(true)
  for (const text of ['2026-02-29', '2026-13-01', '2026-1-1', '2026-12-24T00:00', 'tomorrow', '']) expect(isDay(text)).toBe(false)
})
