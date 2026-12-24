import * as React from 'react'
import * as RCheckbox from '@radix-ui/react-checkbox'
import { Beside, descriptionIdOf, useValue, type Choice } from './choice'
import { cn } from './cva'
import { FieldFrame, useFieldControl, type LabelProps } from './Field'

/** The area to click is larger than the box. */
const Box = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<typeof RCheckbox.Root>>(({ className, ...props }, ref) => (
  <RCheckbox.Root
    ref={ref}
    className={cn(
      'relative inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm border border-border-strong bg-surface text-[var(--openprim-accent-contrast)] before:absolute before:-inset-3 aria-invalid:border-[var(--openprim-danger-9)] focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)] disabled:cursor-not-allowed disabled:opacity-[var(--openprim-opacity-disabled)] data-[state=checked]:border-[var(--openprim-accent-9)] data-[state=checked]:bg-[var(--openprim-accent-9)] data-[state=checked]:hover:bg-[var(--openprim-accent-10)] data-[state=indeterminate]:border-[var(--openprim-accent-9)] data-[state=indeterminate]:bg-[var(--openprim-accent-9)]',
      className,
    )}
    {...props}
  >
    <RCheckbox.Indicator className="group">
      <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M3 8l3.5 3.5L13 4" className="group-data-[state=indeterminate]:hidden" />
        <path d="M3 8h10" className="hidden group-data-[state=indeterminate]:block" />
      </svg>
    </RCheckbox.Indicator>
  </RCheckbox.Root>
))
Box.displayName = 'CheckboxBox'

export interface CheckboxProps extends LabelProps {
  /** `'indeterminate'` shows "partly checked". A click never gives it. */
  checked?: boolean | 'indeterminate'
  defaultChecked?: boolean
  onCheckedChange?(checked: boolean): void
  disabled?: boolean
  /** What the form sends when the box is checked. `on` by default. */
  value?: string
  id?: string
  'aria-label'?: string
  'aria-describedby'?: string
  className?: string
}

function CheckboxControl({
  boxRef, label, onCheckedChange, 'aria-describedby': describedBy, ...props
}: Omit<CheckboxProps, Exclude<keyof LabelProps, 'label'> | 'id'> & { boxRef: React.ForwardedRef<HTMLButtonElement> }) {
  const field = useFieldControl()
  const box = (
    <Box
      ref={boxRef}
      id={field?.id}
      name={field?.name}
      aria-required={field?.required || undefined}
      aria-describedby={describedBy ?? field?.describedBy}
      aria-invalid={field?.invalid || undefined}
      onCheckedChange={(next) => onCheckedChange?.(next === true)}
      {...props}
    />
  )
  if (!label || !field) return box
  return (
    <Beside id={field.id} label={<>{label}{field.required ? <span aria-hidden="true"> *</span> : null}</>}>
      {box}
    </Beside>
  )
}

/** Yes or no, with the label beside the box. */
export const Checkbox = React.forwardRef<HTMLButtonElement, CheckboxProps>(({ id, hint, error, required, name, ...control }, ref) => {
  const own = React.useId()
  return (
    <FieldFrame id={id ?? (control.label ? own : undefined)} hint={hint} error={error} required={required} name={name}>
      <CheckboxControl boxRef={ref} {...control} />
    </FieldFrame>
  )
})
Checkbox.displayName = 'Checkbox'

export interface CheckboxGroupProps<V extends string | number = string> extends LabelProps {
  options: readonly Choice<V>[]
  value?: readonly V[]
  defaultValue?: readonly V[]
  onValueChange?(value: V[]): void
  disabled?: boolean
  'aria-label'?: string
  'aria-labelledby'?: string
  className?: string
}

function CheckboxGroupControl<V extends string | number>({
  options, value, defaultValue = [], onValueChange, disabled, className, ...aria
}: Omit<CheckboxGroupProps<V>, keyof LabelProps>) {
  const field = useFieldControl()
  const ids = React.useId()
  const [current = [], change] = useValue<readonly V[]>(value, defaultValue, (next) => onValueChange?.([...next]))
  // When the form is reset, all boxes change in one go.
  const latest = React.useRef(current)
  latest.current = current
  const turn = (option: V, on: boolean) => {
    latest.current = on ? [...latest.current, option] : latest.current.filter((other) => other !== option)
    change(latest.current)
  }
  return (
    <div
      role="group"
      aria-labelledby={aria['aria-label'] ? undefined : field?.labelId}
      aria-describedby={field?.describedBy}
      {...aria}
      className={cn('flex flex-col', className)}
    >
      {options.map((option, index) => {
        const id = `${ids}-${index}`
        return (
          <Beside key={option.value} id={id} label={option.label} description={option.description}>
            <Box
              id={id}
              name={field?.name}
              value={String(option.value)}
              checked={current.includes(option.value)}
              disabled={disabled || option.disabled}
              aria-describedby={option.description ? descriptionIdOf(id) : undefined}
              onCheckedChange={(on) => turn(option.value, on === true)}
            />
          </Beside>
        )
      })}
    </div>
  )
}

/** Any number of choices, with all of them in view. */
export function CheckboxGroup<V extends string | number = string>({ label, hint, error, required, name, ...control }: CheckboxGroupProps<V>) {
  return (
    <FieldFrame label={label} hint={hint} error={error} required={required} name={name}>
      <CheckboxGroupControl {...control} />
    </FieldFrame>
  )
}
