import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { Calendar, type DateRange } from './Calendar'

describe('Calendar', () => {
  it('exposes grid role and gives back the day that was clicked', () => {
    const onSelect = vi.fn()
    render(<Calendar month={new Date(2025, 5, 1)} onValueChange={onSelect} />)
    expect(screen.getByRole('grid')).toBeTruthy()
    const day = screen.getByRole('button', { name: /June 15/ })
    fireEvent.click(day)
    expect(onSelect).toHaveBeenCalled()
    const selected = onSelect.mock.calls[0]![0] as Date
    expect(selected).toBeInstanceOf(Date)
    expect(selected.getDate()).toBe(15)
    expect(selected.getMonth()).toBe(5)
    expect(selected.getFullYear()).toBe(2025)
  })

  const june = (day: number) => new Date(2025, 5, day)
  const click = (day: number) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`June ${day}\\D`) }))

  it('gives back the range that somebody picked, and starts again with the next click', () => {
    const onValueChange = vi.fn()
    render(<Calendar mode="range" month={june(1)} onValueChange={onValueChange} />)
    click(10)
    expect(onValueChange).toHaveBeenLastCalledWith({ from: june(10), to: undefined })
    click(15)
    expect(onValueChange).toHaveBeenLastCalledWith({ from: june(10), to: june(15) })
    click(20)
    expect(onValueChange).toHaveBeenLastCalledWith({ from: june(20), to: undefined })
    click(5)
    expect(onValueChange).toHaveBeenLastCalledWith({ from: june(5), to: june(20) })
  })

  it('takes the range that the app holds', () => {
    const onValueChange = vi.fn()
    render(<Calendar mode="range" month={june(1)} value={{ from: june(10) }} onValueChange={onValueChange} />)
    click(12)
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith({ from: june(10), to: june(12) })
    // The app has not taken it.
    expect(screen.getByRole('button', { name: /June 12\D/ })).not.toHaveAccessibleName(/selected/)
  })

  it('is empty when the app takes its range back', () => {
    function Trip() {
      const [trip, setTrip] = useState<DateRange>()
      return <><Calendar mode="range" month={june(1)} value={trip} onValueChange={setTrip} /><button onClick={() => setTrip(undefined)}>Clear</button></>
    }
    render(<Trip />)
    click(10)
    click(12)
    expect(screen.getAllByRole('button', { name: /selected/ }).length).toBeGreaterThan(1)
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.queryByRole('button', { name: /selected/ })).toBeNull()
  })

  it('gives back all days that somebody picked, and an empty list after the last one', () => {
    const onValueChange = vi.fn()
    render(<Calendar mode="multiple" month={june(1)} defaultValue={[june(10)]} onValueChange={onValueChange} />)
    click(12)
    expect(onValueChange).toHaveBeenLastCalledWith([june(10), june(12)])
    click(10)
    click(12)
    expect(onValueChange).toHaveBeenLastCalledWith([])
  })

  it('opens at the day that is chosen, and shows nothing for null', () => {
    const { rerender } = render(<Calendar value={new Date(2031, 1, 3)} />)
    expect(screen.getByRole('button', { name: 'Monday, February 3, 2031, selected' })).toBeTruthy()
    rerender(<Calendar value={null} />)
    expect(screen.queryByRole('button', { name: /selected/ })).toBeNull()
  })

  it('names each day with the number that people see', () => {
    render(<Calendar month={new Date(2025, 5, 1)} value={new Date(2025, 5, 15)} />)
    const days = within(screen.getByRole('grid')).getAllByRole('button')
    expect(days.length).toBeGreaterThanOrEqual(30)
    for (const day of days) expect(day).toHaveAccessibleName(expect.stringMatching(new RegExp(`\\b${day.textContent}\\b`)))
    expect(screen.getByRole('button', { name: 'Sunday, June 15, 2025, selected' })).toBeTruthy()
  })

  it('fires onMonthChange with the adjacent month when a nav button is clicked (controlled month)', () => {
    const onMonthChange = vi.fn()
    render(<Calendar month={new Date(2025, 5, 1)} onMonthChange={onMonthChange} />)
    fireEvent.click(screen.getByRole('button', { name: /Previous Month/i }))
    expect(onMonthChange).toHaveBeenCalledTimes(1)
    const arg = onMonthChange.mock.calls[0]![0] as Date
    expect(arg).toBeInstanceOf(Date)
    expect(arg.getMonth()).toBe(4)
    expect(arg.getFullYear()).toBe(2025)
  })

  it('moves focus to the date displayed to the right', async () => {
    const rtl = document.documentElement.dir === 'rtl'
    const selected = new Date(2025, 5, 15)
    render(<Calendar month={selected} value={selected} />)
    const day = screen.getByRole('button', { name: /June 15/ })
    act(() => day.focus())
    fireEvent.keyDown(day, { key: 'ArrowRight' })

    const nextDay = rtl ? /June 14/ : /June 16/
    await waitFor(() => expect(screen.getByRole('button', { name: nextDay })).toHaveFocus())
  })

  it('uses token-backed day/nav states and stays axe-clean', async () => {
    const { container } = render(<Calendar month={new Date(2025, 5, 1)} />)
    expect(screen.getByRole('button', { name: /Previous Month/i }).className).toContain(
      'hover:bg-[var(--openprim-accent-a3)]',
    )
    expect(screen.getByRole('button', { name: /June 15/ }).className).toContain(
      'focus-visible:outline-[color:var(--openprim-focus-ring-color)]',
    )
    await expect(axe(container)).resolves.toHaveNoViolations()
  })

  it('speaks the language of the page, and takes your words', () => {
    document.documentElement.lang = 'de'
    try {
      render(<Calendar month={new Date(2025, 5, 1)} value={new Date(2025, 5, 15)} texts={{ selected: 'ausgewählt', previousMonth: 'Voriger Monat', nextMonth: 'Nächster Monat' }} />)
      expect(screen.getByRole('grid', { name: 'Juni 2025' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Sonntag, 15. Juni 2025, ausgewählt' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Voriger Monat' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Nächster Monat' })).toBeTruthy()
      expect(document.body.textContent).toContain('Mo')
      expect(document.body.textContent).not.toMatch(/June|Mon/)
    } finally {
      document.documentElement.lang = ''
    }
  })

  it('takes a locale of your own, and keeps the days of this calendar', () => {
    render(<Calendar locale="th-TH-u-nu-latn" month={new Date(2025, 5, 1)} />)
    // Not 2568, the year of the Thai calendar.
    expect(screen.getByRole('grid').getAttribute('aria-label')).toContain('2025')
    expect(screen.getByRole('grid')).toHaveAccessibleName(expect.stringContaining('มิถุนายน'))
  })
})
