import type { FieldError, FormDef } from '@openprim/forms'
import { useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { Control } from './controls.js'
import type { SubmitFn } from './seams.js'
import { useFormSubmit } from './useFormSubmit.js'

export interface FormRendererProps {
  form: FormDef
  /** `httpForms('/api/forms').submit`, or a function of your own. */
  submit: SubmitFn
  /** What `formToken` gave on your server. With it, a message that is sent twice is saved once, and `minFillMs` can be checked. */
  token?: Readonly<Record<string, string>>
  /** The address of `handleForms`. The browser sends the form there itself when there is no JavaScript. */
  action?: string
  /** What `readBack` gave on your server: what a visitor without JavaScript typed, and what was wrong with it. */
  back?: { form?: string; errors: readonly FieldError[]; values: Readonly<Record<string, string | string[]>> } | null
  /** Comes above the button and is sent with the form, such as a captcha. Its input is `challengeField` in the `antispam` of the form. */
  children?: ReactNode
  onSuccess?(id: string): void
}

const outOfSight: CSSProperties = { position: 'absolute', left: '-9999px', width: 1, height: 1, overflow: 'hidden' }

/** What is in the form now. Fields come as what they are, and everything else as text. */
function read(form: FormDef, sent: FormData): Record<string, unknown> {
  const { _form: _, ...data } = Object.fromEntries(sent) as Record<string, unknown>
  for (const { name, type } of form.fields) {
    const value = sent.get(name) ?? ''
    data[name] = type === 'checkbox' ? sent.has(name) : type === 'multiselect' ? sent.getAll(name) : type === 'number' && value !== '' ? Number(value) : value
  }
  return data
}

/** A form with its labels and errors. It also works before JavaScript is there, and without it when you give it `action`. */
export function FormRenderer({ form, submit, token = {}, action, back: given, children, onSuccess }: FormRendererProps) {
  // A page can have several forms, and only one of them came back.
  const back = given?.form === undefined || given.form === form.id ? given : null
  const { submit: send, pending, error, fieldErrors } = useFormSubmit(submit)
  const [sent, setSent] = useState(false)
  /** Fields that somebody changed since then, so what was said about them is over. */
  const [changed, setChanged] = useState<readonly string[]>([])
  const summary = useRef<HTMLDivElement>(null)

  const errors = sent ? fieldErrors : (back?.errors ?? [])
  const visible = form.fields.filter(({ type }) => type !== 'hidden').map(({ name }) => name)
  const wrong = errors.filter(({ field }) => visible.includes(field) && !changed.includes(field))
  const message = (sent ? error?.message : undefined)
    ?? errors.find(({ field }) => !visible.includes(field))?.message
    ?? (wrong.length > 0 ? `Please check ${wrong.length === 1 ? 'one field' : `${wrong.length} fields`}.` : undefined)

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (pending) return
    const data = read(form, new FormData(event.currentTarget))
    setSent(true)
    setChanged([])
    const result = await send(form.id, data).catch(() => null) // it is in `error`
    if (result?.ok) onSuccess?.(result.id)
    else requestAnimationFrame(() => summary.current?.focus())
  }

  return (
    <form
      action={action}
      method="post"
      noValidate
      onSubmit={(event) => void onSubmit(event)}
      onChange={(event) => {
        const { name } = event.target as unknown as HTMLInputElement
        setChanged((before) => (before.includes(name) ? before : [...before, name]))
      }}
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="_form" value={form.id} />
      {Object.entries(token).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      {form.antispam?.honeypot ? <input type="text" name={form.antispam.honeypot} aria-hidden="true" tabIndex={-1} autoComplete="off" style={outOfSight} /> : null}

      {form.fields.map((field) => (
        <Control key={field.name} field={field} value={back ? back.values[field.name] : field.default} error={wrong.find((each) => each.field === field.name)?.message} />
      ))}
      {children}

      {message ? <div ref={summary} role="alert" tabIndex={-1} className="text-sm text-danger">{message}</div> : null}
      <button type="submit" disabled={pending} className="self-start rounded border px-4 py-2">{pending ? 'Submitting…' : 'Submit'}</button>
    </form>
  )
}
