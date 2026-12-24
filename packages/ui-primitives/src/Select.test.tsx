import { describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { Select } from './Select'

const FRUIT = [
  { value: 'apple', label: 'Apple' },
  { value: 'banana', label: 'Banana', description: 'From Ecuador' },
  { value: 'cherry', label: 'Cherry', disabled: true },
]

async function choose(name: string, from: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: from }), { key: 'ArrowDown' })
  fireEvent.keyDown(await screen.findByRole('option', { name }), { key: 'Enter' })
}

describe('Select', () => {
  it('has a label, a placeholder and a list, and says what was chosen', async () => {
    const onValueChange = vi.fn()
    const { container } = render(<Select label="Fruit" options={FRUIT} placeholder="Pick one" onValueChange={onValueChange} />)
    const trigger = screen.getByRole('combobox', { name: 'Fruit' })
    expect(trigger).toHaveTextContent('Pick one')
    expect(screen.getByText('Fruit')).toHaveAttribute('for', trigger.id)
    expect(screen.queryByRole('option')).toBeNull()

    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const banana = await screen.findByRole('option', { name: 'Banana' })
    expect(banana).toHaveAccessibleDescription('From Ecuador')
    expect(screen.getByRole('option', { name: 'Cherry' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('listbox')).toHaveAttribute('dir', document.documentElement.dir || 'ltr')
    expect(banana).toHaveClass('ps-8', 'pe-2')
    expect(banana.querySelector('span')).toHaveClass('start-2')

    fireEvent.keyDown(banana, { key: 'Enter' })
    await waitFor(() => expect(onValueChange).toHaveBeenCalledExactlyOnceWith('banana'))
    expect(trigger).toHaveTextContent('Banana')
    await expect(axe(container)).resolves.toHaveNoViolations()
  })

  it('takes an empty text and a number as values', async () => {
    const theme = vi.fn()
    const size = vi.fn()
    render(
      <>
        <Select label="Theme" value="" onValueChange={theme} options={[{ value: '', label: 'Standard' }, { value: 'dark', label: 'Dark' }]} />
        <Select label="Rows" value={10} onValueChange={size} options={[{ value: 10, label: 'Ten' }, { value: 20, label: 'Twenty' }]} />
      </>,
    )
    expect(screen.getByRole('combobox', { name: 'Theme' })).toHaveTextContent('Standard')
    expect(screen.getByRole('combobox', { name: 'Rows' })).toHaveTextContent('Ten')
    await choose('Dark', 'Theme')
    await choose('Twenty', 'Rows')
    expect(theme).toHaveBeenCalledWith('dark')
    expect(size).toHaveBeenCalledWith(20)
  })

  it('shows what the app holds, and the placeholder when that is null or not in the list', () => {
    const { rerender } = render(<Select label="Fruit" options={FRUIT} value="apple" placeholder="Pick one" />)
    const trigger = screen.getByRole('combobox', { name: 'Fruit' })
    expect(trigger).toHaveTextContent('Apple')
    rerender(<Select label="Fruit" options={FRUIT} value={null} placeholder="Pick one" />)
    expect(trigger).toHaveTextContent('Pick one')
    rerender(<Select label="Fruit" options={FRUIT} value="plum" placeholder="Pick one" />)
    expect(trigger).toHaveTextContent('Pick one')
  })

  it('shows its hint and error, and an error does not take the focus away', () => {
    const { rerender } = render(<Select aria-label="Fruit" options={FRUIT} hint="For the salad." required />)
    const trigger = screen.getByRole('combobox', { name: 'Fruit' })
    trigger.focus()
    expect(trigger).toHaveAccessibleDescription('For the salad.')
    expect(trigger).toHaveAttribute('aria-required', 'true')
    expect(trigger).not.toHaveAttribute('aria-invalid')

    rerender(<Select aria-label="Fruit" options={FRUIT} hint="For the salad." error="Choose one." required />)
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAccessibleDescription('For the salad. Choose one.')
    expect(trigger).toHaveAttribute('aria-invalid', 'true')
  })

  it('sends its value with a form, and follows a reset', async () => {
    render(
      <form data-testid="form">
        <Select name="fruit" label="Fruit" options={FRUIT} defaultValue="apple" />
        <Select name="empty" label="Nothing" options={FRUIT} />
      </form>,
    )
    const form = screen.getByTestId<HTMLFormElement>('form')
    expect(Object.fromEntries(new FormData(form))).toEqual({ fruit: 'apple', empty: '' })
    await choose('Banana', 'Fruit')
    expect(new FormData(form).get('fruit')).toBe('banana')
    fireEvent.reset(form)
    expect(new FormData(form).get('fruit')).toBe('apple')
  })

  it('keeps its first value when the list comes later, and a reset goes back to it in any order', async () => {
    const page = (options: typeof FRUIT) => <form data-testid="form"><Select name="fruit" label="Fruit" options={options} defaultValue="banana" /></form>
    const { rerender } = render(page([]))
    const fruit = () => new FormData(screen.getByTestId<HTMLFormElement>('form')).get('fruit')
    rerender(page(FRUIT))
    expect(fruit()).toBe('banana')
    await choose('Apple', 'Fruit')
    expect(fruit()).toBe('apple')
    rerender(page([{ value: 'fig', label: 'Fig' }, ...FRUIT]))
    fireEvent.reset(screen.getByTestId('form'))
    expect(fruit()).toBe('banana')
  })

  it('leaves it to the app what happens without a value that is required', () => {
    render(<form data-testid="form"><Select name="fruit" label="Fruit" options={FRUIT} required /></form>)
    expect(screen.getByTestId<HTMLFormElement>('form').checkValidity()).toBe(true)
  })

  it('keeps its choice when the list changes', () => {
    function Page() {
      const [options, setOptions] = useState(FRUIT)
      return <><Select label="Fruit" options={options} value="banana" /><button onClick={() => setOptions([{ value: 'fig', label: 'Fig' }, ...FRUIT])}>More</button></>
    }
    render(<Page />)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    expect(screen.getByRole('combobox', { name: 'Fruit' })).toHaveTextContent('Banana')
  })
})
