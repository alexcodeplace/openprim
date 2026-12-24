import * as React from 'react'
import { Button, type ButtonProps } from './Button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './Dialog'
import { errorText, wasStopped } from './error-text'
import { useDoneToast } from './toast-context'

export interface ConfirmButtonProps extends Omit<ButtonProps, 'onClick' | 'asChild' | 'type'> {
  /** "Delete this order?" */
  question: string
  /** What happens then, such as "You can't get it back." */
  description?: React.ReactNode
  onConfirm(): unknown
  /** On the button that does it. The same as on this button unless you say otherwise. */
  confirm?: React.ReactNode
  cancel?: React.ReactNode
}

/** A button that asks first. The dialog waits for `onConfirm`, and stays open with the error when it fails. */
export function ConfirmButton({ question, description, onConfirm, confirm, cancel = 'Cancel', done, children, ...button }: ConfirmButtonProps) {
  const toasts = useDoneToast(done, 'ConfirmButton')
  const [open, setOpen] = React.useState(false)
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  async function run() {
    setPending(true)
    setError(null)
    try {
      await onConfirm()
      setOpen(false)
      if (done !== undefined) toasts?.toast({ title: done, tone: 'success' })
    } catch (reason) {
      if (!wasStopped(reason)) setError(errorText(reason))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return
        setError(null)
        setOpen(next)
      }}
    >
      <DialogTrigger asChild>
        <Button {...button}>{children}</Button>
      </DialogTrigger>
      <DialogContent role="alertdialog">
        <div className="flex flex-col gap-4">
          <DialogTitle>{question}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
          {error ? (
            <p role="alert" className="m-0 text-sm text-danger">
              {error}
            </p>
          ) : null}
          {/* The first one gets the focus, so that Enter does nothing yet. */}
          <div className="flex flex-wrap justify-end gap-3">
            <DialogClose asChild>
              <Button>{cancel}</Button>
            </DialogClose>
            <Button tone={button.tone === 'accent' ? 'accent' : 'danger'} onClick={run}>
              {confirm ?? children}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
