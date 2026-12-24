import { cn, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@openprim/ui-primitives'
import { useRef, type ButtonHTMLAttributes, type ComponentType, type ReactNode } from 'react'

export interface ToolButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'> {
  /** What it does. A screen reader says it, and the mouse shows it. */
  readonly label: string
  readonly icon: ComponentType
  /** For a button that is on or off. */
  readonly pressed?: boolean | undefined
}

/** A button in a toolbar. A press leaves the cursor in the text. */
export function ToolButton({ label, icon: Icon, pressed, className, ...props }: ToolButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      className={cn('blocks-tool', className)}
      onMouseDown={(event) => event.preventDefault()}
      {...props}
    >
      <Icon />
    </button>
  )
}

export interface ToolMenuProps {
  readonly label: string
  readonly icon: ComponentType
  readonly disabled?: boolean
  /** Where the focus goes after a choice. Without it, back to the button. */
  readonly afterwards?: () => void
  /** Items of a `DropdownMenu` of `@openprim/ui-primitives`. */
  readonly children: ReactNode
}

/** A button in a toolbar that opens a menu. */
export function ToolMenu({ label, icon: Icon, disabled, afterwards, children }: ToolMenuProps) {
  const isChosen = useRef(false)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={label} title={label} disabled={disabled} className="blocks-tool"><Icon /></button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        onClick={() => { isChosen.current = true }}
        onKeyDown={({ key }) => { isChosen.current = key === 'Enter' || key === ' ' }}
        onCloseAutoFocus={(event) => {
          if (!isChosen.current || !afterwards) return
          isChosen.current = false
          event.preventDefault()
          afterwards()
        }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Buttons that belong together. */
export const ToolGroup = ({ label, children }: { readonly label?: string; readonly children: ReactNode }) => (
  <div role="group" aria-label={label} className="blocks-tool-group">{children}</div>
)
