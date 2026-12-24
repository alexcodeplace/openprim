import * as React from 'react'
import { FormContext } from './form-context'

export interface FieldControlState {
  id: string
  /** The ID of the label, for a group. A `<label for>` can't name one. */
  labelId?: string
  invalid: boolean
  required?: boolean
  describedBy?: string
  name?: string
}

export const FieldContext = React.createContext<FieldControlState | null>(null)

export function useFieldControl(): FieldControlState | null {
  return React.useContext(FieldContext)
}

export const labelIdOf = (controlId: string): string => `${controlId}-label`

/** What every control with a label takes. */
export interface LabelProps {
  /** Shown with the control, and read out with it. */
  label?: string
  hint?: string
  error?: string
  required?: boolean
  /** The name of the value in a form. What the server says about this name shows up here. */
  name?: string
}

/**
 * The hint and the error around a control, and its label above. What it doesn't have comes from a `Field` around it.
 * It is always there, so an error that comes and goes doesn't build the control again.
 */
export function FieldFrame({ id, label, hint, error: given, required, name, children }: LabelProps & { id?: string; children: React.ReactNode }) {
  const outer = useFieldControl()
  const form = React.useContext(FormContext)
  const error = given ?? (name ? form?.errors[name] : undefined)
  const own = React.useId()
  const controlId = id ?? (label ? own : (outer?.id ?? own))
  const hintId = hint ? `${own}-hint` : undefined
  const errorId = error ? `${own}-error` : undefined
  const isRequired = required ?? outer?.required

  return (
    <FieldContext.Provider
      value={{
        id: controlId,
        labelId: label ? labelIdOf(controlId) : outer?.labelId,
        invalid: Boolean(error) || (outer?.invalid ?? false),
        required: isRequired,
        describedBy: [outer?.describedBy, hintId, errorId].filter(Boolean).join(' ') || undefined,
        name: name ?? outer?.name,
      }}
    >
      <div data-field={name} className="flex min-w-0 flex-col gap-1">
        {label ? (
          <label id={labelIdOf(controlId)} htmlFor={controlId} className="text-sm font-medium text-fg">
            {label}
            {isRequired ? <span aria-hidden="true"> *</span> : null}
          </label>
        ) : null}
        {children}
        {hint ? (
          <span id={hintId} className="text-sm text-fg-muted">
            {hint}
          </span>
        ) : null}
        {error ? (
          <span id={errorId} role="alert" className="text-sm text-danger">
            {error}
          </span>
        ) : null}
      </div>
    </FieldContext.Provider>
  )
}

export interface FieldProps extends LabelProps {
  label: string
  htmlFor?: string
  children: React.ReactNode
}

/** A label, a hint and an error around an `Input`, a `Textarea` or a control of your own. The IDs come by themselves. */
export function Field({ htmlFor, ...props }: FieldProps) {
  return <FieldFrame id={htmlFor} {...props} />
}
