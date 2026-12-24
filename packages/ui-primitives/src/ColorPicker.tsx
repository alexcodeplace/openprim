import { cn } from './cva'
import { RadioGroup, type RadioGroupProps } from './RadioGroup'

export interface ColorPickerProps extends Omit<RadioGroupProps, 'options'> {
  presets: Array<{ id: string; label: string; value: string }>
}

export function ColorPicker({ presets, className, ...props }: ColorPickerProps) {
  return (
    <RadioGroup
      {...props}
      className={cn('flex-row flex-wrap gap-x-6', className)}
      options={presets.map(({ value, label }) => ({
        value,
        label: (
          <span className="flex items-center gap-2">
            <span className="h-4 w-4 shrink-0 rounded-full border border-border" style={{ backgroundColor: value }} aria-hidden />
            {label}
          </span>
        ),
      }))}
    />
  )
}
