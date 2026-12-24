import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { Field } from './Field'
import { Input } from './Input'

describe('Input', () => {
  it('associates with Field label for an accessible name', () => {
    render(
      <Field label="Email">
        <Input />
      </Field>,
    )
    const input = screen.getByRole('textbox', { name: 'Email' })
    expect(input.getAttribute('id')).toBeTruthy()
    expect(screen.getByText('Email').getAttribute('for')).toBe(input.getAttribute('id'))
  })

  it('gives the new text, and the event beside it', () => {
    const onValueChange = vi.fn()
    const onChange = vi.fn()
    render(<Input aria-label="Name" onValueChange={onValueChange} onChange={onChange} />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Ada' } })
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('Ada')
    expect(onChange).toHaveBeenCalledOnce()
  })

  it('marks invalid state via aria-invalid (edge: explicit invalid prop)', () => {
    render(<Input aria-label="Code" invalid />)
    expect(screen.getByRole('textbox', { name: 'Code' }).getAttribute('aria-invalid')).toBe('true')
  })

  it('applies token size classes without inline styles', () => {
    render(<Input aria-label="Small" size="sm" />)
    const input = screen.getByRole('textbox', { name: 'Small' })
    expect(input.className).toContain('text-sm')
    expect(input.className).toContain('focus-visible:outline-[color:var(--openprim-focus-ring-color)]')
    expect(input.getAttribute('style')).toBeNull()
  })

  it('stays axe-clean for labeled field markup', async () => {
    const { container } = render(
      <Field label="Email">
        <Input />
      </Field>,
    )
    await expect(axe(container)).resolves.toHaveNoViolations()
  })
})
