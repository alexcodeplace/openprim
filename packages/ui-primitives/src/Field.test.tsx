import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Field } from './Field'
import { Input } from './Input'
import { Radio, RadioGroup } from './RadioGroup'
import { Select, SelectTrigger, SelectValue } from './Select'

const country = (props?: { id?: string; 'aria-label'?: string }) => (
  <Select>
    <SelectTrigger {...props}>
      <SelectValue placeholder="Pick one" />
    </SelectTrigger>
  </Select>
)
const plans = (props?: { 'aria-label'?: string; 'aria-labelledby'?: string }) => (
  <RadioGroup {...props}>
    <Radio value="free" aria-label="Free" />
  </RadioGroup>
)

describe('Field', () => {
  it('wires label htmlFor to the control id for an accessible name', () => {
    render(
      <Field label="Username">
        <Input />
      </Field>,
    )
    const input = screen.getByRole('textbox', { name: 'Username' })
    expect(screen.getByText('Username').getAttribute('for')).toBe(input.getAttribute('id'))
  })

  it('sets aria-invalid on control and role=alert on error text (edge: error set)', () => {
    render(
      <Field label="Email" error="Invalid email">
        <Input />
      </Field>,
    )
    const input = screen.getByRole('textbox', { name: 'Email' })
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid email')
    expect(input.getAttribute('aria-describedby')).toContain(screen.getByRole('alert').id)
  })

  it.each([
    ['Select', 'combobox', country],
    ['RadioGroup', 'radiogroup', plans],
  ] as const)('gives its label, hint, error and required to a %s', (_name, role, control) => {
    render(
      <Field label="Choice" hint="You can change it later." error="Choose one." required>
        {control()}
      </Field>,
    )
    const element = screen.getByRole(role, { name: 'Choice' })
    expect(element).toHaveAccessibleDescription('You can change it later. Choose one.')
    expect(element).toHaveAttribute('aria-invalid', 'true')
    expect(element).toHaveAttribute('aria-required', 'true')
  })

  it('leaves out what the field does not have', () => {
    render(<><Field label="Country">{country()}</Field><Field label="Plan">{plans()}</Field></>)
    for (const element of [screen.getByRole('combobox', { name: 'Country' }), screen.getByRole('radiogroup', { name: 'Plan' })]) {
      for (const name of ['aria-describedby', 'aria-invalid', 'aria-required']) expect(element).not.toHaveAttribute(name)
    }
  })

  it('lets the control name itself', () => {
    render(<><Field label="Country">{country({ id: 'land', 'aria-label': 'Land' })}</Field><Field label="Plan">{plans({ 'aria-label': 'Tariff' })}</Field></>)
    expect(screen.getByRole('combobox', { name: 'Land' })).toHaveAttribute('id', 'land')
    expect(screen.getByRole('radiogroup', { name: 'Tariff' })).toBeTruthy()
  })

  it('connects hint text via aria-describedby', () => {
    render(
      <Field label="Password" hint="At least 8 characters">
        <Input type="password" />
      </Field>,
    )
    const input = screen.getByLabelText('Password')
    const hint = screen.getByText('At least 8 characters')
    expect(input.getAttribute('aria-describedby')).toContain(hint.id)
  })
})
