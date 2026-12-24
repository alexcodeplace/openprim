import { describe, expect, it } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/react'
import { RadioGroup } from './RadioGroup'
import { spokenPhraseUntil } from './sr-test-utils'

describe('RadioGroup [SR]', () => {
  it('announces radiogroup and radio selection changes', async () => {
    render(
      <RadioGroup aria-label="Plan" options={[{ value: 'free', label: 'Free' }, { value: 'pro', label: 'Pro' }]} />,
    )

    const groupPhrase = await spokenPhraseUntil(document.body, (value) => value.toLowerCase().includes('plan'))
    expect(groupPhrase.toLowerCase()).toContain('plan')

    const pro = screen.getByRole('radio', { name: 'Pro' })
    fireEvent.click(pro)
    const selectedPhrase = await spokenPhraseUntil(document.body, (value) => {
      const lowered = value.toLowerCase()
      return lowered.includes('pro') && lowered.includes('checked') && !lowered.includes('not checked')
    })
    expect(selectedPhrase.toLowerCase()).toContain('pro')
    expect(selectedPhrase.toLowerCase()).not.toContain('not checked')
  })
})

