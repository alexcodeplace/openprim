import * as React from 'react'
import * as RRadio from '@radix-ui/react-radio-group'
import { Beside, descriptionIdOf, useValue, type Choice } from './choice'
import { cn } from './cva'
import { FieldFrame, useFieldControl, type LabelProps } from './Field'

export interface RadioGroupProps<V extends string | number = string> extends LabelProps {
  options: readonly Choice<V>[]
  /** `null` when nothing is chosen. */
  value?: V | null
  defaultValue?: V
  onValueChange?(value: V): void
  disabled?: boolean
  'aria-label'?: string
  'aria-labelledby'?: string
  className?: string
}

function RadioGroupControl<V extends string | number>({
  options, value, defaultValue, onValueChange, disabled, className, ...aria
}: Omit<RadioGroupProps<V>, keyof LabelProps>) {
  const field = useFieldControl()
  const ids = React.useId()
  const [current, change] = useValue<V | null>(value, defaultValue, (next) => next !== null && onValueChange?.(next))
  return (
    <RRadio.Root
      aria-labelledby={aria['aria-label'] ? undefined : field?.labelId}
      aria-describedby={field?.describedBy}
      aria-invalid={field?.invalid || undefined}
      {...aria}
      value={current === undefined || current === null ? null : String(current)}
      onValueChange={(next) => change(options.find((option) => String(option.value) === next)?.value)}
      name={field?.name}
      required={field?.required}
      aria-required={field?.required || undefined}
      disabled={disabled}
      className={cn('flex flex-col', className)}
    >
      {options.map((option, index) => {
        const id = `${ids}-${index}`
        return (
          <Beside key={option.value} id={id} label={option.label} description={option.description}>
            <RRadio.Item
              id={id}
              value={String(option.value)}
              disabled={option.disabled}
              aria-describedby={option.description ? descriptionIdOf(id) : undefined}
              className="h-5 w-5 shrink-0 rounded-full border border-border-strong bg-surface focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)] disabled:cursor-not-allowed disabled:opacity-[var(--openprim-opacity-disabled)] data-[state=checked]:border-[var(--openprim-accent-9)]"
            >
              <RRadio.Indicator className="flex h-full w-full items-center justify-center after:block after:h-2.5 after:w-2.5 after:rounded-full after:bg-[var(--openprim-accent-9)]" />
            </RRadio.Item>
          </Beside>
        )
      })}
    </RRadio.Root>
  )
}

/** One choice, with all of them in view. */
export function RadioGroup<V extends string | number = string>({ label, hint, error, required, name, ...control }: RadioGroupProps<V>) {
  return (
    <FieldFrame label={label} hint={hint} error={error} required={required} name={name}>
      <RadioGroupControl {...control} />
    </FieldFrame>
  )
}
