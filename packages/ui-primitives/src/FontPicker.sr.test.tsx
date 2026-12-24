import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/react'
import { FontPicker } from './FontPicker'
import { spokenPhraseUntil } from './sr-test-utils'

const fonts = [
  { id: 'sans', label: 'Sans Serif', stack: 'ui-sans-serif, system-ui, sans-serif' },
  { id: 'mono', label: 'Monospace', stack: 'ui-monospace, monospace' },
]

// Holds the value like an app does.
function ControlledFontPicker() {
  const [value, setValue] = useState(fonts[0]!.stack)
  return <FontPicker fonts={fonts} value={value} onValueChange={setValue} aria-label="Font family" />
}

describe('FontPicker [SR]', () => {
  it('announces trigger and selected font label', async () => {
    render(<ControlledFontPicker />)

    const triggerPhrase = await spokenPhraseUntil(document.body, (value) => value.toLowerCase().includes('font family'))
    expect(triggerPhrase.toLowerCase()).toContain('font family')

    fireEvent.focus(screen.getByRole('combobox', { name: 'Font family' }))
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Font family' }), { key: 'ArrowDown' })
    const option = await screen.findByRole('option', { name: 'Monospace' })
    fireEvent.keyDown(option, { key: 'Enter' })

    const selectedPhrase = await spokenPhraseUntil(document.body, (value) => value.toLowerCase().includes('monospace'))
    expect(selectedPhrase.toLowerCase()).toContain('monospace')
  })
})

