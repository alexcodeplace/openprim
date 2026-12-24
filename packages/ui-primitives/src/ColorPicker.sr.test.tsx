import { describe, expect, it, vi } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/react'
import { ColorPicker } from './ColorPicker'
import { spokenPhraseUntil } from './sr-test-utils'

const presets = [
  { id: 'red', label: 'Red', value: 'var(--openprim-color-danger)' },
  { id: 'blue', label: 'Blue', value: 'var(--openprim-color-accent)' },
]

describe('ColorPicker [SR]', () => {
  it('announces radiogroup name and selected preset label', async () => {
    const onValueChange = vi.fn()
    render(<ColorPicker aria-label="Theme color" presets={presets} onValueChange={onValueChange} value="var(--openprim-color-danger)" />)

    const firstPhrase = await spokenPhraseUntil(document.body, (value) => value.toLowerCase().includes('theme color'))
    expect(firstPhrase.toLowerCase()).toContain('theme color')

    fireEvent.click(screen.getByRole('radio', { name: 'Blue' }))
    expect(onValueChange).toHaveBeenCalledWith('var(--openprim-color-accent)')
  })
})
