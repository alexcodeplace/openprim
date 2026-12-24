import * as React from 'react'
import * as RSelect from '@radix-ui/react-select'
import { useValue, type Choice } from './choice'
import { cn, surface } from './cva'
import { FieldFrame, useFieldControl, type LabelProps } from './Field'

export interface SelectProps<V extends string | number = string> extends LabelProps {
  /** The choices. A value can be a text, also an empty one, or a number. */
  options: readonly Choice<V>[]
  /** `null` when nothing is chosen. */
  value?: V | null
  defaultValue?: V
  onValueChange?(value: V): void
  /** Shown while nothing is chosen. */
  placeholder?: string
  disabled?: boolean
  id?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  className?: string
}

const scrollClasses = 'flex cursor-default items-center justify-center py-1 text-fg-muted'

function Chevron({ up = false }: { up?: boolean }) {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={up ? 'M12 10L8 6L4 10' : 'M4 6L8 10L12 6'} />
    </svg>
  )
}

function SelectControl<V extends string | number>({
  triggerRef, options, value, defaultValue, onValueChange, placeholder, disabled, className, ...aria
}: Omit<SelectProps<V>, keyof LabelProps | 'id'> & { triggerRef: React.ForwardedRef<HTMLButtonElement> }) {
  const field = useFieldControl()
  const descriptions = React.useId()
  const [current, change] = useValue<V | null>(value, defaultValue, (next) => next !== null && onValueChange?.(next))
  // Radix knows only texts, and an empty one means "nothing chosen". So it gets the position, and the app keeps its values.
  const position = options.findIndex((option) => option.value === current)

  // Radix would go back to a position too, and the list can be another one by then.
  const inside = React.useRef<HTMLSpanElement>(null)
  const start = React.useRef(current)
  const resetting = React.useRef(false)
  const restart = React.useRef(() => {})
  restart.current = () => {
    if (current !== start.current) change(start.current)
  }
  React.useEffect(() => {
    const form = inside.current?.closest('form')
    if (!form) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const reset = () => {
      resetting.current = true
      timer = setTimeout(() => { resetting.current = false })
      restart.current()
    }
    form.addEventListener('reset', reset)
    return () => {
      form.removeEventListener('reset', reset)
      clearTimeout(timer)
      resetting.current = false
    }
  }, [])

  return (
    <RSelect.Root
      value={position < 0 ? '' : String(position)}
      onValueChange={(next) => {
        // Nobody can choose the empty text. In a form, Radix says it when the list comes later than the value.
        if (next !== '' && !resetting.current) change(options[Number(next)]?.value)
      }}
      disabled={disabled}
    >
      <RSelect.Trigger
        ref={triggerRef}
        id={field?.id}
        aria-describedby={field?.describedBy}
        aria-invalid={field?.invalid || undefined}
        aria-required={field?.required || undefined}
        className={cn(
          surface({ tone: 'surface', radius: 'md' }),
          'flex min-h-[var(--openprim-touch-min)] items-center justify-between gap-2 border border-border aria-invalid:border-[var(--openprim-danger-9)] px-3 py-2 text-start focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)] disabled:cursor-not-allowed disabled:opacity-[var(--openprim-opacity-disabled)]',
          className,
        )}
        {...aria}
      >
        <span ref={inside} className="truncate">
          <RSelect.Value placeholder={placeholder}>{options[position]?.label}</RSelect.Value>
        </span>
        <RSelect.Icon className="text-fg-muted" aria-hidden>
          <Chevron />
        </RSelect.Icon>
      </RSelect.Trigger>
      {field?.name ? <input type="hidden" name={field.name} value={options[position]?.value ?? ''} disabled={disabled} /> : null}
      <RSelect.Portal>
        <RSelect.Content
          position="popper"
          className={cn(
            surface({ tone: 'surface', radius: 'lg' }),
            'relative z-50 max-h-96 min-w-[var(--radix-select-trigger-width)] overflow-hidden border border-border shadow-[var(--openprim-shadow-md)]',
          )}
        >
          <RSelect.ScrollUpButton className={scrollClasses}><Chevron up /></RSelect.ScrollUpButton>
          <RSelect.Viewport className="p-1">
            {options.map((option, index) => (
              <RSelect.Item
                key={option.value}
                value={String(index)}
                disabled={option.disabled}
                aria-describedby={option.description ? `${descriptions}-${index}` : undefined}
                className="relative flex min-h-[var(--openprim-touch-min)] w-full cursor-default select-none flex-col justify-center rounded-sm py-1.5 ps-8 pe-2 text-sm text-[var(--openprim-accent-11)] outline-none focus:bg-[var(--openprim-accent-4)] active:bg-[var(--openprim-accent-5)] data-[disabled]:opacity-[var(--openprim-opacity-disabled)]"
              >
                <span className="absolute inset-y-0 start-2 inline-flex items-center">
                  <RSelect.ItemIndicator aria-hidden>✓</RSelect.ItemIndicator>
                </span>
                <RSelect.ItemText>{option.label}</RSelect.ItemText>
                {option.description ? <span id={`${descriptions}-${index}`} className="text-fg-muted">{option.description}</span> : null}
              </RSelect.Item>
            ))}
          </RSelect.Viewport>
          <RSelect.ScrollDownButton className={scrollClasses}><Chevron /></RSelect.ScrollDownButton>
        </RSelect.Content>
      </RSelect.Portal>
    </RSelect.Root>
  )
}

/** One choice from a list, with its label, hint and error. */
export const Select = React.forwardRef(function Select<V extends string | number>(
  { id, label, hint, error, required, name, ...control }: SelectProps<V>,
  ref: React.ForwardedRef<HTMLButtonElement>,
) {
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error} required={required} name={name}>
      <SelectControl triggerRef={ref} {...control} />
    </FieldFrame>
  )
}) as <V extends string | number = string>(props: SelectProps<V> & React.RefAttributes<HTMLButtonElement>) => React.ReactElement
