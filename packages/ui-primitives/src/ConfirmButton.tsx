import * as React from 'react'
import { Button, type ButtonProps } from './Button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './Dialog'
import { errorText, wasStopped } from './error-text'
import { goOnAt, placesAround } from './go-on'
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
  /**
   * Where the keyboard goes on when this button is gone with what it has deleted, such as the heading of the list. Without it, that is the
   * next row, then the one before, and then what is around them.
   */
  focusAfter?: React.RefObject<HTMLElement | null>
}

/**
 * A button that asks first. The dialog waits for `onConfirm`, and stays open with the error when it fails, also when your screen shows it, because
 * the dialog lies above that.
 */
export function ConfirmButton({ question, description, onConfirm, confirm, cancel = 'Cancel', focusAfter, done, children, ...button }: ConfirmButtonProps) {
  const toasts = useDoneToast(done, 'ConfirmButton')
  const [open, setOpen] = React.useState(false)
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  const trigger = React.useRef<HTMLButtonElement>(null)
  const confirmed = React.useRef<{ button: HTMLElement; places: HTMLElement[] } | null>(null)
  const after = React.useRef(focusAfter)
  after.current = focusAfter
  const mounted = React.useRef(false)
  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      const last = confirmed.current
      if (!last) return
      // After the dialog has given the focus back, to a button that is not there any more.
      setTimeout(() => {
        const { activeElement, body } = document
        if (!last.button.isConnected && (!activeElement || activeElement === body)) goOnAt([after.current?.current, ...last.places])
      })
    }
  }, [])

  async function run() {
    // The row can be gone before the call has ended.
    confirmed.current = trigger.current && { button: trigger.current, places: placesAround(trigger.current) }
    setPending(true)
    setError(null)
    try {
      await onConfirm()
      setOpen(false)
      if (done !== undefined) toasts?.toast({ title: done, tone: 'success' })
    } catch (reason) {
      confirmed.current = null
      // The row is gone, and the dialog with it. The button inside says it another way.
      if (!mounted.current) throw reason
      if (!wasStopped(reason)) setError(errorText(reason, button.failed))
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
        <Button ref={trigger} {...button}>{children}</Button>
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
            <Button tone={button.tone === 'accent' ? 'accent' : 'danger'} failed={button.failed} onClick={run}>
              {confirm ?? children}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
