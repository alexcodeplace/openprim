import { useFieldControl } from './Field'
import { Select, type SelectProps } from './Select'

export interface FontPickerProps extends Omit<SelectProps, 'options'> {
  fonts: Array<{ id: string; label: string; stack: string }>
}

/** Each font shows its own name in itself. */
export function FontPicker({ fonts, placeholder = 'Select font', ...props }: FontPickerProps) {
  const field = useFieldControl()
  const labelled = props.label ?? field?.labelId
  return (
    <Select
      {...props}
      placeholder={placeholder}
      aria-label={props['aria-label'] ?? (labelled ? undefined : 'Font')}
      options={fonts.map(({ label, stack }) => ({ value: stack, label: <span style={{ fontFamily: stack }}>{label}</span> }))}
    />
  )
}
