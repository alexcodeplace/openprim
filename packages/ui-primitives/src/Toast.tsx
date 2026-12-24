import * as React from 'react'
import * as RadixToast from '@radix-ui/react-toast'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from './cva'
import { useDirection } from './direction'
import { ToastContext, type ToastContextValue, type ToastOptions } from './toast-context'

export type { ToastOptions } from './toast-context'

interface ToastRecord extends ToastOptions {
  id: string
  open: boolean
}

const toastVariants = cva(
  'pointer-events-auto relative flex w-full max-w-sm flex-col gap-1 rounded-md border border-border p-4 pe-10 shadow-[var(--openprim-shadow-sm)]',
  {
    variants: {
      tone: {
        neutral: 'bg-surface text-fg',
        success: 'bg-success text-success-fg',
        warning: 'bg-warning text-warning-fg',
        danger: 'bg-danger text-danger-fg',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
)

function nextToastId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `toast-${Math.random().toString(36).slice(2)}`
}

/** What screen readers say around the messages. */
export interface ToastTexts {
  /** Before each message. */
  message: string
  /** The place where they stand. `{hotkey}` is the key that goes there. */
  messages: string
  close: string
}

const TEXTS: ToastTexts = { message: 'Notification', messages: 'Notifications ({hotkey})', close: 'Dismiss notification' }

export interface ToastProviderProps {
  children: React.ReactNode
  /** Your own words, for example in another language. */
  texts?: Partial<ToastTexts>
}

export function ToastProvider({ children, texts: ownTexts }: ToastProviderProps) {
  const texts = { ...TEXTS, ...ownTexts }
  const direction = useDirection()
  const [toasts, setToasts] = React.useState<ToastRecord[]>([])

  const dismiss = React.useCallback((id?: string) => {
    setToasts((current) =>
      id ? current.map((toast) => (toast.id === id ? { ...toast, open: false } : toast)) : current.map((toast) => ({ ...toast, open: false })),
    )
  }, [])

  const toast = React.useCallback((options: ToastOptions) => {
    const id = nextToastId()
    setToasts((current) => [...current, { ...options, id, open: true }])
    return id
  }, [])

  const handleOpenChange = React.useCallback((id: string, open: boolean) => {
    if (!open) {
      setToasts((current) => current.filter((item) => item.id !== id))
    }
  }, [])

  const value = React.useMemo(() => ({ toast, dismiss }), [toast, dismiss])
  return (
    <ToastContext.Provider value={value}>
      <RadixToast.Provider label={texts.message} swipeDirection={direction === 'rtl' ? 'left' : 'right'}>
        {children}
        {toasts.map((item) => (
          <ToastItem key={item.id} item={item} close={texts.close} onOpenChange={handleOpenChange} />
        ))}
        <RadixToast.Viewport
          label={texts.messages}
          dir={direction}
          className="fixed bottom-0 end-0 z-50 flex max-h-screen w-full flex-col-reverse gap-2 p-4 sm:max-w-sm"
        />
      </RadixToast.Provider>
    </ToastContext.Provider>
  )
}

function ToastItem({
  item,
  close,
  onOpenChange,
}: {
  item: ToastRecord
  close: string
  onOpenChange: (id: string, open: boolean) => void
}) {
  const tone = item.tone ?? 'neutral'
  const type = tone === 'danger' ? 'foreground' : 'background'

  return (
    <RadixToast.Root
      open={item.open}
      type={type}
      duration={item.durationMs}
      className={cn(toastVariants({ tone }))}
      onOpenChange={(open) => onOpenChange(item.id, open)}
    >
      <RadixToast.Title className="text-sm font-semibold">{item.title}</RadixToast.Title>
      {item.description ? (
        <RadixToast.Description className="text-sm opacity-90">{item.description}</RadixToast.Description>
      ) : null}
      <RadixToast.Close
        aria-label={close}
        className="absolute end-2 top-2 rounded-sm text-inherit opacity-70 hover:bg-[var(--openprim-neutral-a3)] active:bg-[var(--openprim-neutral-a4)] focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)]"
      >
        ×
      </RadixToast.Close>
    </RadixToast.Root>
  )
}

export function useToast(): ToastContextValue {
  const context = React.useContext(ToastContext)
  if (!context) {
    throw new Error('useToast must be used within ToastProvider')
  }
  return context
}

export type ToastTone = NonNullable<ToastOptions['tone']>
export type ToastVariantProps = VariantProps<typeof toastVariants>
