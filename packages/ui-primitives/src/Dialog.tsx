import * as React from 'react'
import * as RDialog from '@radix-ui/react-dialog'
import { cn } from './cva'

export const Dialog = RDialog.Root
export const DialogTrigger = RDialog.Trigger
export const DialogPortal = RDialog.Portal
export const DialogClose = RDialog.Close

/** The name of the dialog. A screen reader says it when the dialog opens. */
export const DialogTitle = React.forwardRef<React.ElementRef<typeof RDialog.Title>, React.ComponentPropsWithoutRef<typeof RDialog.Title>>(
  ({ className, ...props }, ref) => <RDialog.Title ref={ref} className={cn('ui:m-0 ui:text-lg ui:font-semibold', className)} {...props} />,
)
DialogTitle.displayName = 'DialogTitle'

/** What it is about. A screen reader says it after the title. */
export const DialogDescription = React.forwardRef<
  React.ElementRef<typeof RDialog.Description>,
  React.ComponentPropsWithoutRef<typeof RDialog.Description>
>(({ className, ...props }, ref) => <RDialog.Description ref={ref} className={cn('ui:m-0 ui:text-sm ui:text-fg-muted', className)} {...props} />)
DialogDescription.displayName = 'DialogDescription'

const contentClasses =
  'ui:fixed ui:inset-[50%_auto_auto_50%] ui:-translate-1/2 ui:max-h-[calc(100dvh-var(--openprim-space-8))] ui:w-[min(var(--container-lg),calc(100vw-var(--openprim-space-8)))] ui:overflow-y-auto ui:p-6 ui:z-[var(--openprim-z-modal)] ui:rounded-lg ui:border ui:border-border ui:bg-surface ui:text-fg ui:shadow-[var(--openprim-shadow-lg)] focus-visible:ui:outline-[length:var(--openprim-focus-ring-width)] focus-visible:ui:outline-[color:var(--openprim-focus-ring-color)] focus-visible:ui:outline-offset-[var(--openprim-focus-ring-offset)]'

export const DialogContent = React.forwardRef<
  React.ElementRef<typeof RDialog.Content>,
  React.ComponentPropsWithoutRef<typeof RDialog.Content>
>(({ className, ...props }, ref) => (
  <RDialog.Portal>
    <RDialog.Overlay className="fixed inset-0 z-[var(--openprim-z-modal)] bg-[var(--openprim-backdrop)]" />
    <RDialog.Content ref={ref} className={cn(contentClasses, className)} {...props} />
  </RDialog.Portal>
))
DialogContent.displayName = 'DialogContent'
