import { DayPicker, type DateRange as RdpDateRange } from 'react-day-picker'
import { cn, surface } from './cva'
import { useDirection } from './direction'

// Platform-owned date range. The public `CalendarProps` seam MUST NOT carry the
// optional-peer date library's range type — it ships from the same barrel as every
// other primitive, so leaking it would break the type contract for any consumer
// (e.g. Badge-only) without that optional peer installed. The peer's type is used
// internal-only (function-body casts), erased from the published DTS.
// (Line comments, not a /** */ doc block — keeps the peer's package name out of dist/index.d.ts so the leak-check grep stays clean.)
export interface DateRange {
  from?: Date
  to?: Date
}

export interface CalendarProps {
  selected?: Date | Date[] | DateRange
  /** The day that was clicked, in every mode. `undefined` when nothing is chosen any more. */
  onSelect?(d: Date | undefined): void
  mode?: 'single' | 'multiple' | 'range'
  month?: Date
  onMonthChange?(month: Date): void
}

const labels = {
  // The day stands alone, "June 15, 2025" and not "June 15th": people say the number that they see on the button.
  labelDayButton: (date: Date, chosen: { today?: boolean; selected?: boolean }) =>
    [chosen.today && 'Today', date.toLocaleDateString('en-US', { dateStyle: 'full' }), chosen.selected && 'selected'].filter(Boolean).join(', '),
}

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
    'inline-flex h-[var(--openprim-touch-min)] w-[var(--openprim-touch-min)] items-center justify-center rounded-md text-sm text-fg hover:bg-[var(--openprim-accent-4)] hover:text-[var(--openprim-accent-contrast)] active:bg-[var(--openprim-accent-5)] active:text-[var(--openprim-accent-contrast)] focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)]',
  ),
  selected:
    'bg-[var(--openprim-accent-9)] text-[var(--openprim-accent-contrast)] hover:bg-[var(--openprim-accent-10)] hover:text-[var(--openprim-accent-contrast)] active:bg-[var(--openprim-accent-11)]',
  today: 'border border-border',
  outside: 'text-fg-muted opacity-50',
  disabled: 'text-fg-muted opacity-[var(--openprim-opacity-disabled)]',
}

export function Calendar({ selected, onSelect, mode = 'single', month, onMonthChange }: CalendarProps) {
  const direction = useDirection()
  if (mode === 'multiple') {
    return (
      <DayPicker
        mode="multiple"
        dir={direction}
        selected={selected as Date[] | undefined}
        month={month}
        onMonthChange={onMonthChange}
        onSelect={(dates, day) => onSelect?.(dates?.length ? day : undefined)}
        classNames={calendarClassNames}
        labels={labels}
        showOutsideDays
      />
    )
  }

  if (mode === 'range') {
    const range = selected as DateRange | undefined
    return (
      <DayPicker
        mode="range"
        dir={direction}
        selected={range ? ({ from: range.from, to: range.to } as RdpDateRange) : undefined}
        month={month}
        onMonthChange={onMonthChange}
        onSelect={(range, day) => onSelect?.(range?.from ? day : undefined)}
        classNames={calendarClassNames}
        labels={labels}
        showOutsideDays
      />
    )
  }

  return (
    <DayPicker
      mode="single"
      dir={direction}
      selected={selected as Date | undefined}
      month={month}
      onMonthChange={onMonthChange}
      onSelect={(date) => onSelect?.(date)}
      classNames={calendarClassNames}
        labels={labels}
      showOutsideDays
    />
  )
}
