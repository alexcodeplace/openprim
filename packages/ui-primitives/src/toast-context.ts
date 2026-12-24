import * as React from 'react'

export interface ToastOptions {
  title: string
  description?: string
  tone?: 'neutral' | 'success' | 'warning' | 'danger'
  durationMs?: number
}

export interface ToastContextValue {
  /** Returns the ID for `dismiss`. */
  toast: (options: ToastOptions) => string
  /** Closes one toast. Without an ID it closes all of them. */
  dismiss: (id?: string) => void
}

/** In a file of its own, so that a `Button` can show a message without bringing the toasts along. */
export const ToastContext = React.createContext<ToastContextValue | null>(null)

/** The toasts for `done`. Without a provider nobody would see the message, so it says so. */
export function useDoneToast(done: string | undefined, name: string): ToastContextValue | null {
  const toasts = React.useContext(ToastContext)
  if (done !== undefined && !toasts) throw new Error(`<${name} done> shows a message, so it needs a <ToastProvider> around it.`)
  return toasts
}
