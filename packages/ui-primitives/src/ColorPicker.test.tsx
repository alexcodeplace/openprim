import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { axe } from 'vitest-axe'
import { ColorPicker } from './ColorPicker'

const presets = [
  { id: 'red', label: 'Red', value: 'var(--openprim-color-danger)' },
  { id: 'blue', label: 'Blue', value: 'var(--openprim-color-accent)' },
  { id: 'green', label: 'Green', value: 'var(--openprim-color-success)' },
]

describe('ColorPicker', () => {
  it('exposes radiogroup with text-labeled radios and fires onValueChange with the preset value', () => {
    const onValueChange = vi.fn()
    render(<ColorPicker presets={presets} onValueChange={onValueChange} aria-label="Theme color" />)
    expect(screen.getByRole('radiogroup', { name: 'Theme color' })).toBeTruthy()
    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(3)
    expect(screen.getByRole('radio', { name: 'Red' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Blue' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Green' })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Blue' }))
    expect(onValueChange).toHaveBeenCalledWith('var(--openprim-color-accent)')
  })

  it('stays axe-clean', async () => {
    const { container } = render(<ColorPicker presets={presets} onValueChange={() => {}} aria-label="Theme color" />)
    await expect(axe(container)).resolves.toHaveNoViolations()
  })
})
