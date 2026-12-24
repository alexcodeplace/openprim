import * as React from 'react'
import * as RSwitch from '@radix-ui/react-switch'
import { Beside } from './choice'
import { cn } from './cva'
import { FieldFrame, useFieldControl, type LabelProps } from './Field'

export interface SwitchProps extends LabelProps {
  checked?: boolean
  defaultChecked?: boolean
  onCheckedChange?(checked: boolean): void
  disabled?: boolean
  id?: string
  'aria-label'?: string
  'aria-describedby'?: string
  className?: string
}

function SwitchControl({
  switchRef, label, className, 'aria-describedby': describedBy, ...props
}: Omit<SwitchProps, Exclude<keyof LabelProps, 'label'> | 'id'> & { switchRef: React.ForwardedRef<HTMLButtonElement> }) {
  const field = useFieldControl()
  const control = (
    <RSwitch.Root
      ref={switchRef}
      id={field?.id}
      name={field?.name}
      aria-required={field?.required || undefined}
      aria-describedby={describedBy ?? field?.describedBy}
      aria-invalid={field?.invalid || undefined}
      className={cn(
        'inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-border-strong bg-surface px-0.5 transition-colors focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)] disabled:cursor-not-allowed disabled:opacity-[var(--openprim-opacity-disabled)] data-[state=checked]:border-[var(--openprim-accent-9)] data-[state=checked]:bg-[var(--openprim-accent-9)]',
        className,
      )}
      {...props}
    >
      <RSwitch.Thumb className="block h-3.5 w-3.5 rounded-full bg-fg transition-transform data-[state=checked]:translate-x-4 data-[state=checked]:bg-[var(--openprim-accent-contrast)] [&:dir(rtl)]:data-[state=checked]:-translate-x-4" />
    </RSwitch.Root>
  )
  if (!label || !field) return control
  return <Beside id={field.id} label={label}>{control}</Beside>
}

/** On or off at once, with the label beside the switch. */
export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(({ id, hint, error, required, name, ...control }, ref) => {
  const own = React.useId()
  return (
    <FieldFrame id={id ?? (control.label ? own : undefined)} hint={hint} error={error} required={required} name={name}>
      <SwitchControl switchRef={ref} {...control} />
    </FieldFrame>
  )
})
Switch.displayName = 'Switch'
