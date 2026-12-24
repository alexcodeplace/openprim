import * as React from 'react'
import { DayPicker, Nav, type NavProps } from 'react-day-picker'
import { useHeld } from './choice'
import { cn, surface } from './cva'
import { useDirection } from './direction'
import { useLocale } from './locale'

export interface DateRange {
  from?: Date
  to?: Date
}

/** What somebody can pick. Without a `value` the calendar remembers it itself. */
type Choice =
  | { mode?: 'single'; value?: Date | null; defaultValue?: Date; onValueChange?(value: Date | undefined): void }
  | { mode: 'multiple'; value?: Date[]; defaultValue?: Date[]; onValueChange?(value: Date[]): void }
  /** The first click starts a range, and `to` is missing. The second ends it, also when it is an earlier day. The next one starts again. */
  | { mode: 'range'; value?: DateRange | null; defaultValue?: DateRange; onValueChange?(value: DateRange | undefined): void }

/** The words of a calendar. Days and months come from the browser, in the language of the page. */
export interface CalendarTexts {
  today: string
  selected: string
  previousMonth: string
  nextMonth: string
}

const TEXTS: CalendarTexts = {
  today: 'Today',
  selected: 'selected',
  previousMonth: 'Go to the Previous Month',
  nextMonth: 'Go to the Next Month',
}

export type CalendarProps = Choice & {
  /** The month that shows. Without it, people start at the day that is chosen, or today. */
  month?: Date
  onMonthChange?(month: Date): void
  /** Such as `de` or `ar-EG`. The language of the page, from `<html lang>`, unless you say otherwise. */
  locale?: string
  /** Your own words, for example in another language. */
  texts?: Partial<CalendarTexts>
}

/** 0 is Sunday. Not every browser knows it. */
function firstWeekday(locale: string): 0 | 1 | 2 | 3 | 4 | 5 | 6 | undefined {
  const info = new Intl.Locale(locale) as { getWeekInfo?(): { firstDay: number }; weekInfo?: { firstDay: number } }
  const day = (info.getWeekInfo?.() ?? info.weekInfo)?.firstDay
  return day === undefined ? undefined : ((day % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6)
}

function wordsFor(locale: string, { today, selected, previousMonth, nextMonth }: CalendarTexts) {
  const format = (options: Intl.DateTimeFormatOptions) => {
    // The boxes are the days of this calendar, also where people use another one.
    const formatter = new Intl.DateTimeFormat(locale, { ...options, calendar: 'gregory' })
    return (date: Date) => formatter.format(date)
  }
  const month = format({ month: 'long', year: 'numeric' })
  const day = format({ dateStyle: 'full' })
  const number = new Intl.NumberFormat(locale)
  return {
    weekStartsOn: firstWeekday(locale),
    formatters: {
      formatCaption: month,
      formatWeekdayName: format({ weekday: 'short' }),
      formatDay: (date: Date) => number.format(date.getDate()),
    },
    labels: {
      labelGrid: month,
      labelWeekday: format({ weekday: 'long' }),
      labelPrevious: () => previousMonth,
      labelNext: () => nextMonth,
      // The day stands alone, "June 15, 2025" and not "June 15th": people say the number that they see on the button.
      labelDayButton: (date: Date, chosen: { today?: boolean; selected?: boolean }) =>
        [chosen.today && today, day(date), chosen.selected && selected].filter(Boolean).join(', '),
    },
  }
}

// Two buttons that say what they do. As a landmark, each calendar on a page would need a name of its own for them.
const components = { Nav: (props: NavProps) => <Nav {...props} role="none" aria-label={undefined} /> }

const calendarClassNames = {
  root: cn(surface({ tone: 'surface', radius: 'lg' }), 'p-3'),
  month_caption: 'flex items-center justify-center text-fg',
  nav: 'flex items-center gap-1 [&_.rdp-chevron:dir(rtl)]:-scale-x-100',
  button_previous: cn(
    surface({ tone: 'surface', radius: 'md' }),
    'inline-flex h-[var(--openprim-touch-min)] w-[var(--openprim-touch-min)] items-center justify-center border border-border hover:bg-[var(--openprim-accent-a3)] active:bg-[var(--openprim-accent-a4)] focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)]',
  ),
  button_next: cn(
    surface({ tone: 'surface', radius: 'md' }),
    'inline-flex h-[var(--openprim-touch-min)] w-[var(--openprim-touch-min)] items-center justify-center border border-border hover:bg-[var(--openprim-accent-a3)] active:bg-[var(--openprim-accent-a4)] focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)]',
  ),
  month_grid: 'w-full border-collapse',
  weekdays: 'text-fg-muted',
  weekday: 'text-center text-sm font-normal',
  week: '',
  day: 'p-0 text-center',
  day_button: cn(
    'inline-flex h-[var(--openprim-touch-min)] w-[var(--openprim-touch-min)] items-center justify-center rounded-md text-sm text-fg hover:bg-[var(--openprim-accent-4)] active:bg-[var(--openprim-accent-5)] focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)]',
  ),
  // The classes go on the cell, and the button inside has colors of its own.
  selected:
    'bg-[var(--openprim-accent-9)] hover:bg-[var(--openprim-accent-10)] [&>button]:text-[var(--openprim-accent-contrast)] [&>button:hover]:bg-transparent [&>button:active]:bg-transparent',
  today: 'border border-border',
  outside: 'text-fg-muted opacity-50',
  disabled: 'text-fg-muted opacity-[var(--openprim-opacity-disabled)]',
}

/** `undefined` leaves it to the calendar until the app has given a value, and `null` is nothing. */
function useOwn<V>(value: V | null | undefined, start: V | undefined, onValueChange?: (value: V) => void) {
  const [own, setOwn] = React.useState(start)
  const change = (next: V) => {
    setOwn(() => next)
    onValueChange?.(next)
  }
  return [useHeld<V | null>(value, own) ?? undefined, change] as const
}

export function Calendar({ month, onMonthChange, locale: ownLocale, texts, ...choice }: CalendarProps) {
  const locale = useLocale(ownLocale)
  const { today, selected, previousMonth, nextMonth } = { ...TEXTS, ...texts }
  const words = React.useMemo(() => wordsFor(locale, { today, selected, previousMonth, nextMonth }), [locale, today, selected, previousMonth, nextMonth])
  const [value, change] = useOwn<unknown>(choice.value, choice.defaultValue, choice.onValueChange as ((value: unknown) => void) | undefined)
  const first = value instanceof Date ? value : Array.isArray(value) ? (value as Date[])[0] : (value as DateRange | undefined)?.from
  const shared = {
    dir: useDirection(),
    month,
    defaultMonth: first,
    onMonthChange,
    classNames: calendarClassNames,
    ...words,
    components,
    showOutsideDays: true,
  }

  if (choice.mode === 'multiple') {
    return <DayPicker {...shared} mode="multiple" selected={value as Date[] | undefined} onSelect={(days) => change(days ?? [])} />
  }
  if (choice.mode === 'range') {
    const range = value as DateRange | undefined
    return <DayPicker {...shared} mode="range" resetOnSelect selected={range && { from: range.from, to: range.to }} onSelect={change} />
  }
  return <DayPicker {...shared} mode="single" selected={value as Date | undefined} onSelect={change} />
}
