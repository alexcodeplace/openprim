import * as React from 'react'

/** One of the choices in a list. */
export interface Choice<V extends string | number = string> {
  value: V
  label: React.ReactNode
  /** A second line in smaller words. */
  description?: string
  disabled?: boolean
}

/** The value that the app holds, or the control's own when the app doesn't hold one. */
export function useValue<T>(value: T | undefined, start: T | undefined, onChange?: (value: T) => void) {
  const [own, setOwn] = React.useState(start)
  const change = (next: T | undefined) => {
    setOwn(() => next)
    if (next !== undefined) onChange?.(next)
  }
  return [value === undefined ? own : value, change] as const
}

/** A small control with its label beside it. A click on the label counts, too. */
export function Beside({ id, label, description, children }: { id: string; label: React.ReactNode; description?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 py-3 text-sm text-fg">
      {children}
      <div className="min-w-0">
        <label htmlFor={id} className="cursor-pointer">
          {label}
        </label>
        {description ? (
          <p id={descriptionIdOf(id)} className="m-0 text-fg-muted">
            {description}
          </p>
        ) : null}
      </div>
    </div>
  )
}

export const descriptionIdOf = (controlId: string): string => `${controlId}-description`
