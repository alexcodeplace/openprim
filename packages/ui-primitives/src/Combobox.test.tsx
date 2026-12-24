import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { Combobox, type ComboboxOption, type ComboboxRequest } from './Combobox'
import { Dialog, DialogContent, DialogTitle } from './Dialog'

const PEOPLE: ComboboxOption[] = [
  { value: '1', label: 'Ada Lovelace', description: 'London' },
  { value: '2', label: 'Grace Hopper', description: 'New York' },
  { value: '3', label: 'Alan Turing', description: 'London', disabled: true },
]
const field = (name = 'Author') => screen.getByRole<HTMLInputElement>('combobox', { name })
const names = () => screen.queryAllByRole('option').map((option) => option.querySelector('span:not([aria-hidden])')?.textContent)
const key = (name: string) => fireEvent.keyDown(field(), { key: name })
const type = (text: string) => fireEvent.change(field(), { target: { value: text } })
/** The moment that it waits for the next letter, and the answer. */
const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(250) }) }

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('Combobox', () => {
  it('finds what somebody types, and gives back the option', async () => {
    const onValueChange = vi.fn()
    const { container } = render(<Combobox label="Author" options={PEOPLE} onValueChange={onValueChange} />)
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.click(field())
    expect(names()).toEqual(['Ada Lovelace', 'Grace Hopper', 'Alan Turing'])
    expect(field()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('listbox', { name: 'Author' })).toBeTruthy()

    type('new y')
    expect(names()).toEqual(['Grace Hopper'])
    expect(screen.getByRole('status')).toHaveTextContent('1 result')
    vi.useRealTimers()
    await expect(axe(container)).resolves.toHaveNoViolations()

    key('Enter')
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith(PEOPLE[1])
    expect(field()).toHaveValue('Grace Hopper')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('works with the keyboard alone', () => {
    const onValueChange = vi.fn()
    render(<Combobox label="Author" options={PEOPLE} onValueChange={onValueChange} />)
    key('ArrowDown')
    expect(field()).not.toHaveAttribute('aria-activedescendant')
    key('ArrowDown')
    key('ArrowDown')
    key('ArrowUp')
    const first = screen.getByRole('option', { name: /Ada/ })
    expect(field()).toHaveAttribute('aria-activedescendant', first.id)
    key('ArrowDown')
    key('ArrowDown')
    key('Enter') // nobody can choose this one
    expect(onValueChange).not.toHaveBeenCalled()
    key('Escape')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('goes back to the choice when somebody leaves, and clears it with the text', () => {
    const onValueChange = vi.fn()
    render(<Combobox label="Author" options={PEOPLE} defaultValue={PEOPLE[0]} onValueChange={onValueChange} />)
    type('xyz')
    expect(screen.getByText('Nothing found.', { selector: 'p:not([role])' })).toBeTruthy()
    fireEvent.blur(field())
    expect(field()).toHaveValue('Ada Lovelace')
    type('')
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith(null)
    fireEvent.blur(field())
    expect(field()).toHaveValue('')
  })

  it('takes several, and each can be removed', () => {
    const onValueChange = vi.fn()
    function Authors() {
      const [authors, setAuthors] = useState<readonly ComboboxOption[]>([PEOPLE[0]!])
      return <Combobox label="Author" multiple options={PEOPLE} value={authors} onValueChange={(next) => { setAuthors(next); onValueChange(next.map(({ value }) => value)) }} />
    }
    render(<Authors />)
    fireEvent.click(field())
    fireEvent.click(screen.getByRole('option', { name: /Grace/ }))
    expect(onValueChange).toHaveBeenLastCalledWith(['1', '2'])
    expect(screen.getByRole('listbox')).toHaveAttribute('aria-multiselectable', 'true')
    expect(screen.getByRole('option', { name: /Grace/ })).toHaveAttribute('aria-selected', 'true')

    fireEvent.click(screen.getByRole('option', { name: /Grace/ }))
    expect(onValueChange).toHaveBeenLastCalledWith(['1'])
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ada Lovelace' }))
    expect(onValueChange).toHaveBeenLastCalledWith([])
    expect(field()).toHaveFocus()
    fireEvent.click(screen.getByRole('option', { name: /Grace/ }))
    key('Backspace')
    expect(onValueChange).toHaveBeenLastCalledWith([])
  })

  it('shows a very long list in parts', () => {
    const many = Array.from({ length: 120 }, (_, index) => ({ value: String(index), label: `Entry ${index}` }))
    render(<Combobox label="Author" options={many} />)
    fireEvent.click(field())
    expect(names()).toHaveLength(50)
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(names()).toHaveLength(100)
  })

  it('sends the values with a form, and not what was typed', () => {
    render(<form data-testid="form"><Combobox name="author" label="Author" multiple options={PEOPLE} defaultValue={PEOPLE.slice(0, 2)} required error="Too many." /></form>)
    type('Al')
    expect([...new FormData(screen.getByTestId<HTMLFormElement>('form'))]).toEqual([['author', '1'], ['author', '2']])
    expect(field()).toHaveAccessibleDescription('Too many.')
    expect(field()).toHaveAttribute('aria-required', 'true')
  })

  it('goes back to its first choice when the form is reset', () => {
    render(
      <form data-testid="form">
        <Combobox name="author" label="Author" options={PEOPLE} defaultValue={PEOPLE[0]} />
        <Combobox name="readers" label="Readers" multiple options={PEOPLE} defaultValue={PEOPLE.slice(0, 2)} />
      </form>,
    )
    const form = screen.getByTestId<HTMLFormElement>('form')
    type('')
    fireEvent.click(screen.getByRole('button', { name: 'Remove Grace Hopper' }))
    expect([...new FormData(form)]).toEqual([['readers', '1']])
    fireEvent.reset(form)
    expect([...new FormData(form)]).toEqual([['author', '1'], ['readers', '1'], ['readers', '2']])
    expect(field()).toHaveValue('Ada Lovelace')
  })

  it('closes alone with Escape, and not the dialog around it', () => {
    render(<Dialog defaultOpen><DialogContent><DialogTitle>Edit</DialogTitle><Combobox label="Author" options={PEOPLE} /></DialogContent></Dialog>)
    fireEvent.click(field())
    key('Escape')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
    key('Escape')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Combobox with a server', () => {
  const pages = () => vi.fn(async ({ query, cursor }: ComboboxRequest) => cursor
    ? { items: [PEOPLE[2]!], nextCursor: null }
    : { items: PEOPLE.slice(0, 2).filter(({ label }) => label.toLowerCase().includes(query)), nextCursor: query ? null : 'next' })
  const asked = (load: ReturnType<typeof pages>) => load.mock.calls.map(([{ query, cursor }]) => [query, cursor])

  it('asks when the list opens, once for a word, and for the next page', async () => {
    const load = pages()
    render(<Combobox label="Author" load={load} />)
    await settle()
    expect(load).not.toHaveBeenCalled()
    fireEvent.click(field())
    expect(screen.getByRole('status')).toHaveTextContent('Loading…')
    await settle()
    expect(names()).toEqual(['Ada Lovelace', 'Grace Hopper'])
    expect(screen.getByRole('status')).toHaveTextContent('2 or more results')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show more' })) })
    expect(names()).toHaveLength(3)

    for (const text of ['g', 'gr', 'gra']) type(text)
    await settle()
    expect(names()).toEqual(['Grace Hopper'])
    expect(asked(load)).toEqual([['', undefined], ['', 'next'], ['gra', undefined]])
  })

  it('gets the next page when the arrow key reaches the end', async () => {
    render(<Combobox label="Author" load={pages()} />)
    key('ArrowDown')
    await settle()
    for (let press = 0; press < 3; press++) await act(async () => { key('ArrowDown') })
    expect(names()).toHaveLength(3)
  })

  it('says why it failed, and tries again', async () => {
    const load = vi.fn<(request: ComboboxRequest) => Promise<{ items: ComboboxOption[]; nextCursor: null }>>()
      .mockRejectedValueOnce(new Error('There was no answer.')).mockResolvedValue({ items: PEOPLE, nextCursor: null })
    render(<Combobox label="Author" load={load} />)
    fireEvent.click(field())
    await settle()
    expect(screen.getByRole('alert')).toHaveTextContent('There was no answer.')
    await act(async () => { fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' })) })
    expect(names()).toHaveLength(3)
    expect(field()).toHaveFocus()
  })
})
