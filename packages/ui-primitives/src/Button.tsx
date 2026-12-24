import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { isOnScreen } from '@openprim/util/react'
import { cn } from './cva'
import { errorText, wasStopped } from './error-text'
import { FormContext } from './form-context'
import { useDoneToast } from './toast-context'

export interface ButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> {
  /**
   * When it gives back a promise, the button waits for it: it is busy, and ignores more clicks. A failure shows as a message, unless it stands in
   * the `error` of one of our hooks that your screen uses.
   */
  onClick?(event: React.MouseEvent<HTMLButtonElement>): unknown
  /** The message when it has worked, such as "Entry moved to the trash". For `type="submit"` the `Form` has it. */
  done?: string
  /** The message when it has failed, and the error has no words of its own. */
  failed?: string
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
  ({ asChild, tone = 'surface', size = 'md', type, className, onClick, done, failed, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button'
    const toasts = useDoneToast(done, 'Button')
    const form = React.useContext(FormContext)
    const [waiting, setWaiting] = React.useState(false)
    const running = React.useRef(false)
    const busy = waiting || (type === 'submit' && form?.pending === true)

    async function wait(work: PromiseLike<unknown>) {
      running.current = true
      setWaiting(true)
      try {
        await work
        if (done !== undefined) toasts?.toast({ title: done, tone: 'success' })
      } catch (error) {
        if (wasStopped(error) || isOnScreen(error)) return
        // Nobody would see it. So the browser reports it, as it does without a button.
        if (!toasts) throw error
        toasts.toast({ title: errorText(error, failed), tone: 'danger' })
      } finally {
        running.current = false
        setWaiting(false)
      }
    }

    function click(event: React.MouseEvent<HTMLButtonElement>) {
      if (busy || running.current) return event.preventDefault()
      const work = onClick?.(event)
      if (typeof (work as PromiseLike<unknown> | undefined)?.then === 'function') void wait(work as PromiseLike<unknown>)
      else if (done !== undefined && type !== 'submit' && !event.defaultPrevented) toasts?.toast({ title: done, tone: 'success' })
    }

    return (
      <Comp
        ref={ref}
        type={asChild ? type : (type ?? 'button')}
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        className={cn(baseClasses, sizeClasses[size], toneClasses[tone], className)}
        onClick={click}
        {...props}
      />
    )
  },
)
Button.displayName = 'Button'
