import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { RadioGroup } from './RadioGroup'

const PLANS = [
  { value: 'free', label: 'Free' },
  { value: 'pro', label: 'Pro', description: 'With support' },
  { value: 'old', label: 'Old', disabled: true },
]

describe('RadioGroup', () => {
  it('has a label and a list, and says what was chosen', async () => {
    const onValueChange = vi.fn()
    const { container } = render(<RadioGroup label="Plan" options={PLANS} onValueChange={onValueChange} />)
    expect(screen.getByRole('radiogroup', { name: 'Plan' })).toBeTruthy()
    expect(screen.getAllByRole('radio')).toHaveLength(3)
    expect(screen.getByRole('radio', { name: 'Old' })).toBeDisabled()
    expect(screen.getByRole('radio', { name: 'Pro' })).toHaveAccessibleDescription('With support')

    fireEvent.click(screen.getByText('Pro'))
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('pro')
    expect(screen.getByRole('radio', { name: 'Pro' })).toBeChecked()
    await expect(axe(container)).resolves.toHaveNoViolations()
  })

  it('takes an empty text and a number as values, and null for nothing', () => {
    const onValueChange = vi.fn()
    const options = [{ value: 0, label: 'Never' }, { value: 30, label: 'Monthly' }]
    const { rerender } = render(<RadioGroup label="Email" value={null} options={options} onValueChange={onValueChange} />)
    for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }))
    expect(onValueChange).toHaveBeenCalledWith(30)
    rerender(<RadioGroup label="Email" value={0} options={options} />)
    expect(screen.getByRole('radio', { name: 'Never' })).toBeChecked()
  })

  it('shows its hint and error', () => {
    render(<RadioGroup label="Plan" options={PLANS} hint="You can change it later." error="Choose a plan." required />)
    const group = screen.getByRole('radiogroup', { name: 'Plan' })
    expect(group).toHaveAccessibleDescription('You can change it later. Choose a plan.')
    expect(group).toHaveAttribute('aria-invalid', 'true')
    expect(group).toHaveAttribute('aria-required', 'true')
  })

  it('sends its value with a form', () => {
    render(<form data-testid="form"><RadioGroup name="plan" label="Plan" options={PLANS} defaultValue="free" /></form>)
    const form = screen.getByTestId<HTMLFormElement>('form')
    expect(new FormData(form).get('plan')).toBe('free')
  })
})
