import * as React from 'react'

export interface FormState {
  pending: boolean
  /** What the server said, by the name of the field. */
  errors: Readonly<Record<string, string>>
}

export const FormContext = React.createContext<FormState | null>(null)
