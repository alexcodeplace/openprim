import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cn } from './cva'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: keyof typeof toneClasses
  size?: keyof typeof sizeClasses
  /** Gives the looks to the child, for example a link. */
  asChild?: boolean
}

const baseClasses =
  'ui:inline-flex ui:min-h-[var(--openprim-touch-min)] ui:items-center ui:justify-center ui:gap-2 ui:rounded-md ui:font-medium focus-visible:ui:outline-[length:var(--openprim-focus-ring-width)] focus-visible:ui:outline-[color:var(--openprim-focus-ring-color)] focus-visible:ui:outline-offset-[var(--openprim-focus-ring-offset)] disabled:ui:cursor-not-allowed disabled:ui:opacity-[var(--openprim-opacity-disabled)] aria-[busy=true]:ui:cursor-progress aria-[busy=true]:ui:opacity-[var(--openprim-opacity-muted)]'

const sizeClasses = {
  sm: 'ui:text-sm ui:px-3',
  md: 'ui:text-base ui:px-4',
  lg: 'ui:text-lg ui:px-5',
} as const

const toneClasses = {
  accent:
    'ui:bg-[var(--openprim-accent-9)] ui:text-[var(--openprim-accent-contrast)] hover:ui:bg-[var(--openprim-accent-10)] active:ui:bg-[var(--openprim-accent-10)]',
  surface:
    'ui:bg-[var(--openprim-neutral-3)] ui:text-[var(--openprim-neutral-12)] hover:ui:bg-[var(--openprim-neutral-4)] active:ui:bg-[var(--openprim-neutral-5)]',
  danger:
    'ui:bg-[var(--openprim-danger-9)] ui:text-[var(--openprim-danger-contrast)] hover:ui:bg-[var(--openprim-danger-10)] active:ui:bg-[var(--openprim-danger-10)]',
  fg: 'ui:bg-transparent ui:text-fg hover:ui:bg-[var(--openprim-neutral-a3)] active:ui:bg-[var(--openprim-neutral-a5)]',
  'fg-muted':
    'ui:bg-transparent ui:text-fg-muted hover:ui:bg-[var(--openprim-neutral-a3)] active:ui:bg-[var(--openprim-neutral-a5)]',
} as const

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ asChild, tone = 'surface', size = 'md', type, className, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button'
    return (
      <Comp
        ref={ref}
        type={asChild ? type : (type ?? 'button')}
        className={cn(baseClasses, sizeClasses[size], toneClasses[tone], className)}
        {...props}
      />
    )
  },
)
Button.displayName = 'Button'
