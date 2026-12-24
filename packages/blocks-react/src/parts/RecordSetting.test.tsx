// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShellProvider, type Shell } from '../editor/shell'
import { textsFor } from '../texts'
import type { BlockEditorHost, HostRecord } from '../types'
import { RecordSetting, RecordsSetting, type RecordSettingProps, type RecordsSettingProps } from './RecordSetting'

type FindRecords = NonNullable<BlockEditorHost['findRecords']>
const MENUS: readonly HostRecord[] = [{ id: 4, title: 'Main menu' }, { id: '12', title: 'Footer 2026' }, { id: 'x-1', title: 'No number' }]
const find: FindRecords = async (words, { ids }) => MENUS.filter(({ id, title }) => (ids ? ids.map(String).includes(String(id)) : title.toLowerCase().includes(words.toLowerCase())))

function Around({ host, children }: { host: BlockEditorHost; children: ReactNode }) {
  return <ShellProvider value={{ host, words: textsFor(undefined) } as unknown as Shell}>{children}</ShellProvider>
}

function openOne(host: BlockEditorHost, props: Partial<RecordSettingProps> = {}) {
  const onChange = vi.fn<(record: HostRecord | undefined) => void>()
  function One() {
    const [value, setValue] = useState(props.value)
    return (
      <Around host={host}>
        <RecordSetting label="Menu" typingHint="Its number" kind="menu" {...props} value={value} onChange={(record) => { onChange(record); setValue(record?.id) }} />
      </Around>
    )
  }
  render(<One />)
  return onChange
}

const field = (role: 'combobox' | 'textbox') => screen.getByRole<HTMLInputElement>(role, { name: 'Menu' })
const type = (role: 'combobox' | 'textbox', value: string) => fireEvent.change(field(role), { target: { value } })
const titles = () => screen.queryAllByRole('option').map((option) => option.textContent)

afterEach(() => { vi.useRealTimers() })

describe('a record of the app', () => {
  it('is found by its words, and is written with the number that the content needs', async () => {
    const onChange = openOne({ findRecords: find })
    type('combobox', 'foot')
    fireEvent.click(await screen.findByRole('option', { name: 'Footer 2026' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ id: 12, title: 'Footer 2026' })
    expect(field('combobox')).toHaveValue('Footer 2026')
  })

  it('is not offered when the content could not name it', async () => {
    openOne({ findRecords: find })
    fireEvent.click(field('combobox'))
    await screen.findByRole('option', { name: 'Main menu' })
    expect(titles()).toEqual(['Main menu', 'Footer 2026'])
  })

  it('shows the title of the one that is there, and its number until the app answers', async () => {
    const findRecords = vi.fn<FindRecords>(find)
    openOne({ findRecords }, { value: 4 })
    expect(field('combobox')).toHaveValue('4')
    expect(await screen.findByDisplayValue('Main menu')).toBe(field('combobox'))
    expect(findRecords).toHaveBeenCalledExactlyOnceWith('', expect.objectContaining({ kind: 'menu', ids: [4] }))
  })

  it('goes away with its text', async () => {
    const onChange = openOne({ findRecords: find }, { value: 4 })
    await screen.findByDisplayValue('Main menu')
    type('combobox', '')
    expect(onChange).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('can be typed as a number, also when the search does not work', async () => {
    const onChange = openOne({ findRecords: () => Promise.reject(new Error('secret of the server')) })
    type('combobox', 'main')
    expect(await screen.findByRole('alert')).toHaveTextContent('The search did not work.')
    type('combobox', '77')
    await screen.findByRole('option', { name: 'Use “77”' })
    fireEvent.keyDown(field('combobox'), { key: 'Enter' })
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ id: 77, title: '77' })
  })

  it('can be typed as a number when the app never answers', async () => {
    vi.useFakeTimers()
    const onChange = openOne({ findRecords: () => new Promise(() => undefined) })
    type('combobox', '77')
    // The moment that it waits for the next letter, and then the app.
    for (const wait of [300, 2100]) await act(async () => { await vi.advanceTimersByTimeAsync(wait) })
    fireEvent.keyDown(field('combobox'), { key: 'Enter' })
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ id: 77, title: '77' })
  })

  it('is typed when the app finds none, and takes only what can be one', () => {
    const onChange = openOne({}, { value: 4 })
    expect(field('textbox')).toHaveAccessibleDescription('Its number')
    type('textbox', '9')
    fireEvent.blur(field('textbox'))
    expect(onChange).toHaveBeenLastCalledWith({ id: 9, title: '9' })
    type('textbox', 'main')
    fireEvent.blur(field('textbox'))
    expect(onChange).toHaveBeenLastCalledWith(undefined)
  })

  it('has a short name when it is a pattern, and the search stays the first choice', async () => {
    const onChange = openOne({ findRecords: async () => [{ id: 'theme/hero', title: 'Hero' }] }, { kind: 'pattern' })
    type('combobox', 'her')
    await screen.findByRole('option', { name: 'Use “her”' })
    expect(titles()).toEqual(['Hero', 'Use “her”'])
    fireEvent.keyDown(field('combobox'), { key: 'Enter' })
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ id: 'theme/hero', title: 'Hero' })
  })
})

describe('several records of the app', () => {
  const openSome = (host: BlockEditorHost, props: Partial<RecordsSettingProps> = {}) => {
    const onChange = vi.fn<(records: readonly HostRecord[]) => void>()
    render(<Around host={host}><RecordsSetting label="Menu" typingHint="Their numbers" kind="term" taxonomy="category" value={[4]} {...props} onChange={onChange} /></Around>)
    return onChange
  }

  it('are added to those that are there', async () => {
    const findRecords = vi.fn<FindRecords>(find)
    const onChange = openSome({ findRecords })
    expect(await screen.findByRole('button', { name: 'Remove Main menu' })).toBeInTheDocument()
    type('combobox', 'foot')
    fireEvent.click(await screen.findByRole('option', { name: 'Footer 2026' }))
    expect(onChange.mock.lastCall?.[0].map(({ id }) => id)).toEqual([4, 12])
    expect(findRecords.mock.lastCall?.[1].taxonomy).toBe('category')
  })

  it('are typed when the app finds none', () => {
    const onChange = openSome({})
    type('textbox', '4, 7 x 7')
    fireEvent.blur(field('textbox'))
    expect(onChange.mock.lastCall?.[0].map(({ id }) => id)).toEqual([4, 7])
  })
})
