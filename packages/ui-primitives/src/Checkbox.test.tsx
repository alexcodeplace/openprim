import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { Checkbox, CheckboxGroup } from './Checkbox'

describe('Checkbox', () => {
  it('has its label beside it, and a click on the label counts', async () => {
    const onCheckedChange = vi.fn()
    const { container } = render(<Checkbox label="Delete the definition" onCheckedChange={onCheckedChange} />)
    fireEvent.click(screen.getByText('Delete the definition'))
    expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(true)
    expect(screen.getByRole('checkbox', { name: 'Delete the definition' })).toBeChecked()
    await expect(axe(container)).resolves.toHaveNoViolations()
  })

  it('works without a label of its own', () => {
    render(<Checkbox aria-label="Accept terms" id="terms" />)
    expect(screen.getByRole('checkbox', { name: 'Accept terms' })).toHaveAttribute('id', 'terms')
  })

  it('shows "partly checked", and a click gives true', () => {
    const onCheckedChange = vi.fn()
    render(<Checkbox label="Select all" checked="indeterminate" onCheckedChange={onCheckedChange} />)
    const box = screen.getByRole('checkbox', { name: 'Select all' })
    expect(box).toHaveAttribute('aria-checked', 'mixed')
    fireEvent.click(box)
    expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('shows its hint and error', () => {
    render(<Checkbox label="I accept the terms" hint="They are short." error="Please accept them." required />)
    const box = screen.getByRole('checkbox', { name: /^I accept the terms/ })
    expect(box).toHaveAccessibleDescription('They are short. Please accept them.')
    expect(box).toHaveAttribute('aria-invalid', 'true')
    expect(box).toHaveAttribute('aria-required', 'true')
  })

  it('sends its value with a form when it is checked', () => {
    render(<form data-testid="form"><Checkbox name="news" value="yes" label="News" /></form>)
    const form = screen.getByTestId<HTMLFormElement>('form')
    expect(new FormData(form).has('news')).toBe(false)
    fireEvent.click(screen.getByRole('checkbox', { name: 'News' }))
    expect(new FormData(form).get('news')).toBe('yes')
  })
})

describe('CheckboxGroup', () => {
  const ROLES = [{ value: 'admin', label: 'Admin' }, { value: 'editor', label: 'Editor', description: 'Writes and publishes' }, { value: 'guest', label: 'Guest', disabled: true }]

  it('gives back all chosen values', async () => {
    const onValueChange = vi.fn()
    const { container } = render(<CheckboxGroup label="Roles" options={ROLES} defaultValue={['admin']} onValueChange={onValueChange} />)
    expect(screen.getByRole('group', { name: 'Roles' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'Admin' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Editor' })).toHaveAccessibleDescription('Writes and publishes')
    expect(screen.getByRole('checkbox', { name: 'Guest' })).toBeDisabled()

    fireEvent.click(screen.getByText('Editor'))
    expect(onValueChange).toHaveBeenLastCalledWith(['admin', 'editor'])
    fireEvent.click(screen.getByText('Admin'))
    expect(onValueChange).toHaveBeenLastCalledWith(['editor'])
    await expect(axe(container)).resolves.toHaveNoViolations()
  })

  it('goes back to its first values when the form is reset', () => {
    render(<form data-testid="form"><CheckboxGroup name="role" label="Roles" options={ROLES.slice(0, 2)} defaultValue={['admin']} /></form>)
    fireEvent.click(screen.getByText('Editor'))
    fireEvent.click(screen.getByText('Admin'))
    fireEvent.reset(screen.getByTestId('form'))
    expect(screen.getByRole('checkbox', { name: 'Admin' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Editor' })).not.toBeChecked()
  })

  it('keeps values that are not in the list', () => {
    const onValueChange = vi.fn()
    render(<CheckboxGroup label="Roles" options={ROLES} value={['owner']} onValueChange={onValueChange} />)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Admin' }))
    expect(onValueChange).toHaveBeenCalledWith(['owner', 'admin'])
  })

  it('shows its hint and error, and sends every value with a form', () => {
    render(<form data-testid="form"><CheckboxGroup name="role" label="Roles" options={ROLES} defaultValue={['admin', 'editor']} hint="One or more." error="Not both." /></form>)
    expect(screen.getByRole('group', { name: 'Roles' })).toHaveAccessibleDescription('One or more. Not both.')
    expect(new FormData(screen.getByTestId<HTMLFormElement>('form')).getAll('role')).toEqual(['admin', 'editor'])
  })
})
