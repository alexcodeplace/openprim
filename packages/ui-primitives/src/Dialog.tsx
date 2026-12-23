import * as React from 'react'
import * as RDialog from '@radix-ui/react-dialog'
import { cn, surface } from './cva'

export const Dialog = RDialog.Root
export const DialogTrigger = RDialog.Trigger
export const DialogPortal = RDialog.Portal
export const DialogClose = RDialog.Close
// Accessible-name path (hard floor): DialogContent renders aria-labelledby/
// aria-describedby pointing at these — a consumer MUST be able to mount them.
export const DialogTitle = RDialog.Title
export const DialogDescription = RDialog.Description

// `:where` lets a class of the app win, for example with `asChild`.
const place =
  '[:where(&)]:fixed [:where(&)]:inset-[50%_auto_auto_50%] [:where(&)]:-translate-1/2 [:where(&)]:max-h-[calc(100dvh-var(--openprim-space-8))] [:where(&)]:w-[min(var(--container-lg),calc(100vw-var(--openprim-space-8)))] [:where(&)]:overflow-y-auto [:where(&)]:p-6'

export const DialogContent = React.forwardRef<
  React.ElementRef<typeof RDialog.Content>,
  Omit<React.ComponentPropsWithoutRef<typeof RDialog.Content>, 'className'>
>((props, ref) => (
  <RDialog.Portal>
    <RDialog.Overlay className="fixed inset-0 z-[var(--openprim-z-modal)] bg-[rgb(0_0_0/var(--openprim-opacity-overlay))]" />
    <RDialog.Content
      ref={ref}
      className={cn(
        surface({ tone: 'surface', radius: 'lg' }),
        place,
        'z-[var(--openprim-z-modal)] border border-border shadow-[var(--openprim-shadow-lg)] focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)]',
      )}
      {...props}
    />
  </RDialog.Portal>
))
DialogContent.displayName = 'DialogContent'
