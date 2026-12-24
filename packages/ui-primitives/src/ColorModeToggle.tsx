import * as React from 'react'
import * as RRadio from '@radix-ui/react-radio-group'
import { getColorMode, setColorMode, subscribeToColorMode, type ColorMode } from '@openprim/ui-tokens'
import { cn } from './cva'

export interface ColorModeToggleProps {
  /** For screen readers. */
  label?: string
  /** Your own words, for example in another language. */
  texts?: Partial<Record<ColorMode, string>>
  className?: string
}

const MODES = ['light', 'dark', 'system'] as const
const TEXTS = { light: 'Light', dark: 'Dark', system: 'System' }

/** Light, dark, or like the computer. The browser remembers it: put `colorModeScript` of `@openprim/ui-tokens` into the head of your pages. */
export function ColorModeToggle({ label = 'Light or dark', texts, className }: ColorModeToggleProps) {
  const mode = React.useSyncExternalStore(subscribeToColorMode, getColorMode, () => 'system' as const)
  return (
    <RRadio.Root
      aria-label={label}
      orientation="horizontal"
      value={mode}
      onValueChange={(next) => setColorMode(next as ColorMode)}
      className={cn('inline-flex w-fit gap-1 rounded-md bg-surface-raised p-1', className)}
    >
      {MODES.map((each) => (
        <RRadio.Item
          key={each}
          value={each}
          className="inline-flex min-h-[var(--openprim-touch-min)] items-center rounded-sm px-3 text-sm text-fg-muted hover:text-fg focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)] data-[state=checked]:bg-bg data-[state=checked]:text-fg data-[state=checked]:shadow-[var(--openprim-shadow-sm)]"
        >
          {texts?.[each] ?? TEXTS[each]}
        </RRadio.Item>
      ))}
    </RRadio.Root>
  )
}
