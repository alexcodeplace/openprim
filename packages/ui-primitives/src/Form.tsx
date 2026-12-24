import * as React from 'react'
import { isOnScreen } from '@openprim/util/react'
import { cn } from './cva'
import { errorText, wasStopped } from './error-text'
import { FormContext } from './form-context'
import { ToastContext } from './toast-context'

export interface FormProps extends Omit<React.FormHTMLAttributes<HTMLFormElement>, 'onSubmit'> {
  /** Saves it. `data` has the values by their names, or take them from your state. What it throws shows up in the form. */
  onSubmit(data: FormData, event: React.FormEvent<HTMLFormElement>): unknown
  /** The message when it has worked, such as "Settings saved". */
  done?: string
  /** The message when it has failed, and the error has no words of its own. */
  failed?: string
}

const CONTROL = ['input:not([type="hidden"])', 'textarea', 'select', 'button', '[contenteditable="true"]'].map((control) => `${control}:not([aria-hidden="true"]):not(:disabled)`).join(',')
const placesIn = (form: HTMLFormElement) => [...form.querySelectorAll<HTMLElement>('[data-field]')]

interface Failure {
  /** Empty when the screen shows it already. */
  message: string
  errors: Record<string, string>
}

/** The errors with a place in this form go there, and all the others into the message at the end. */
function readFailure(error: unknown, form: HTMLFormElement, failed?: string): Failure {
  const given = (error as { fields?: unknown } | null)?.fields
  const fields = (Array.isArray(given) ? given : []).filter(
    (each): each is { field: string; message: string } => typeof each?.field === 'string' && typeof each.message === 'string',
  )
  const names = new Set(placesIn(form).map((place) => place.dataset.field))
  const elsewhere = fields.filter(({ field }) => !names.has(field)).map(({ message }) => message)
  return {
    message: [...new Set(isOnScreen(error) ? elsewhere : [errorText(error, failed), ...elsewhere])].join(' '),
    errors: Object.fromEntries(fields.filter(({ field }) => names.has(field)).reverse().map(({ field, message }) => [field, message])),
  }
}

/**
 * A form that saves. While it does, its button waits and nothing is sent twice. An error of the server shows up at the field with its
 * name, and the first of them gets the focus.
 */
export const Form = React.forwardRef<HTMLFormElement, FormProps>(({ onSubmit, done, failed, children, className, ...props }, ref) => {
  const toasts = React.useContext(ToastContext)
  const own = React.useRef<HTMLFormElement | null>(null)
  const running = React.useRef(false)
  const [pending, setPending] = React.useState(false)
  const [failure, setFailure] = React.useState<Failure | null>(null)
  const [worked, setWorked] = React.useState(false)

  React.useEffect(() => {
    if (!failure || !own.current) return
    const first = placesIn(own.current).find((place) => failure.errors[place.dataset.field ?? ''] !== undefined)
    // Not the first button in it, which can be one that takes something out of a list.
    const control = first?.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)') ?? first?.querySelector<HTMLElement>(CONTROL)
    control?.focus()
  }, [failure])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    // A form in a dialog that this one has opened sends its event here, too.
    if (event.target !== event.currentTarget) return
    event.preventDefault()
    if (running.current) return
    const form = event.currentTarget
    running.current = true
    setPending(true)
    setFailure(null)
    setWorked(false)
    try {
      await onSubmit(new FormData(form), event)
      if (done === undefined) return
      if (toasts) toasts.toast({ title: done, tone: 'success' })
      else setWorked(true)
    } catch (error) {
      if (wasStopped(error)) return
      if (own.current) return setFailure(readFailure(error, form, failed))
      // The form is gone, so its message would be, too.
      if (isOnScreen(error)) return
      if (!toasts) throw error
      toasts.toast({ title: errorText(error, failed), tone: 'danger' })
    } finally {
      running.current = false
      setPending(false)
    }
  }

  const state = React.useMemo(() => ({ pending, errors: failure?.errors ?? {} }), [pending, failure])
  return (
    <FormContext.Provider value={state}>
      <form
        ref={(form) => {
          own.current = form
          if (typeof ref === 'function') ref(form)
          else if (ref) ref.current = form
        }}
        aria-busy={pending || undefined}
        className={cn('ui:grid ui:gap-4 [&>button]:ui:justify-self-start', className)}
        onSubmit={(event) => void submit(event)}
        {...props}
      >
        {children}
        {failure?.message ? (
          <p role="alert" className="m-0 text-sm text-danger">
            {failure.message}
          </p>
        ) : null}
        {worked ? (
          <p role="status" className="m-0 text-sm text-success">
            {done}
          </p>
        ) : null}
      </form>
    </FormContext.Provider>
  )
})
Form.displayName = 'Form'
