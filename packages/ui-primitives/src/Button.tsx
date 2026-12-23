import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cn, type SurfaceProps } from './cva'

export interface ButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'style'>,
    SurfaceProps {
  asChild?: boolean
}

const buttonBaseClasses =
  'inline-flex min-h-[var(--openprim-touch-min)] items-center justify-center gap-2 focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)] disabled:cursor-not-allowed disabled:opacity-[var(--openprim-opacity-disabled)] aria-[busy=true]:cursor-progress aria-[busy=true]:opacity-[var(--openprim-opacity-muted)]'

const buttonRadiusClasses = {
  none: 'rounded-none',
  sm: 'rounded-sm',
  md: 'rounded-md',
  lg: 'rounded-lg',
  xl: 'rounded-xl',
  full: 'rounded-full',
} as const

// `:where` lets a class of the app win, for example with `asChild`.
const buttonSizeClasses = {
  sm: 'text-sm [:where(&)]:px-3',
  base: 'text-base [:where(&)]:px-4',
  lg: 'text-lg [:where(&)]:px-5',
} as const

const buttonToneClasses = {
  accent:
    'bg-[var(--openprim-accent-9)] text-[var(--openprim-accent-contrast)] hover:bg-[var(--openprim-accent-10)] active:bg-[var(--openprim-accent-11)]',
  surface:
    'bg-[var(--openprim-neutral-3)] text-[var(--openprim-neutral-12)] hover:bg-[var(--openprim-neutral-4)] active:bg-[var(--openprim-neutral-5)]',
  danger:
    'bg-[var(--openprim-danger-9)] text-[var(--openprim-danger-contrast)] hover:bg-[var(--openprim-danger-10)] active:bg-[var(--openprim-danger-11)]',
  fg:
    'bg-transparent text-fg hover:bg-[var(--openprim-neutral-a3)] active:bg-[var(--openprim-neutral-a5)]',
  'fg-muted':
    'bg-transparent text-fg-muted hover:bg-[var(--openprim-neutral-a3)] active:bg-[var(--openprim-neutral-a5)]',
} as const

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ asChild, tone, radius, size, type, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button'
    const resolvedTone = tone ?? 'surface'
    const resolvedRadius = radius ?? 'md'
    const resolvedSize = size ?? 'base'
    return (
      <Comp
        ref={ref}
        type={asChild ? type : (type ?? 'button')}
        className={cn(buttonRadiusClasses[resolvedRadius], buttonSizeClasses[resolvedSize], buttonBaseClasses, buttonToneClasses[resolvedTone])}
        {...props}
      />
    )
  },
)
Button.displayName = 'Button'
