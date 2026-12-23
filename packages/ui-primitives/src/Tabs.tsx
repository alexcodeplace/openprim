import * as React from 'react'
import * as RTabs from '@radix-ui/react-tabs'
import { Badge } from './Badge'
import { cn } from './cva'

/** The values that have a `TabsContent`. */
const Panels = React.createContext<{ values: readonly string[]; add: (value: string) => () => void } | null>(null)

export const Tabs = React.forwardRef<
  React.ElementRef<typeof RTabs.Root>,
  React.ComponentPropsWithoutRef<typeof RTabs.Root>
>((props, ref) => {
  const [values, setValues] = React.useState<readonly string[]>([])
  const add = React.useCallback((value: string) => {
    setValues((all) => [...all, value])
    return () => setValues((all) => all.filter((_, index) => index !== all.indexOf(value)))
  }, [])
  const panels = React.useMemo(() => ({ values, add }), [values, add])
  return (
    <Panels.Provider value={panels}>
      <RTabs.Root ref={ref} {...props} />
    </Panels.Provider>
  )
})
Tabs.displayName = 'Tabs'

export const TabsList = React.forwardRef<
  React.ElementRef<typeof RTabs.List>,
  React.ComponentPropsWithoutRef<typeof RTabs.List>
>(({ className, ...props }, ref) => (
  <RTabs.List
    ref={ref}
    className={cn('inline-flex items-center gap-2 rounded-lg bg-[var(--openprim-neutral-3)] p-1', className)}
    {...props}
  />
))
TabsList.displayName = 'TabsList'

export const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof RTabs.Trigger>,
  React.ComponentPropsWithoutRef<typeof RTabs.Trigger>
>(({ className, ...props }, ref) => (
  <RTabs.Trigger
    ref={ref}
    // Tabs can be a filter, without a panel. Then there is nothing to point to.
    {...(!React.useContext(Panels)?.values.includes(props.value) && { 'aria-controls': undefined })}
    className={cn(
      'inline-flex min-h-[var(--openprim-touch-min)] items-center gap-2 rounded-md px-3 text-[var(--openprim-accent-11)] data-[state=inactive]:bg-[var(--openprim-accent-3)] data-[state=inactive]:hover:bg-[var(--openprim-accent-4)] data-[state=inactive]:active:bg-[var(--openprim-accent-5)] data-[state=active]:bg-[var(--openprim-accent-9)] data-[state=active]:text-[var(--openprim-accent-contrast)] focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)] disabled:cursor-not-allowed disabled:opacity-[var(--openprim-opacity-disabled)]',
      className,
    )}
    {...props}
  />
))
TabsTrigger.displayName = 'TabsTrigger'

export const TabsContent = React.forwardRef<
  React.ElementRef<typeof RTabs.Content>,
  React.ComponentPropsWithoutRef<typeof RTabs.Content>
>(({ className, ...props }, ref) => {
  const add = React.useContext(Panels)?.add
  React.useEffect(() => add?.(props.value), [add, props.value])
  return (
    <RTabs.Content
      ref={ref}
      className={cn('focus-visible:outline-[length:var(--openprim-focus-ring-width)] focus-visible:outline-[color:var(--openprim-focus-ring-color)] focus-visible:outline-offset-[var(--openprim-focus-ring-offset)]', className)}
      {...props}
    />
  )
})
TabsContent.displayName = 'TabsContent'

export function tabBadgeTone(
  count: number,
  warnAt: number,
  dangerAt: number,
): 'neutral' | 'warning' | 'danger' {
  if (count >= dangerAt) return 'danger'
  if (count >= warnAt) return 'warning'
  return 'neutral'
}

export interface TabsTriggerWithBadgeProps
  extends React.ComponentPropsWithoutRef<typeof RTabs.Trigger> {
  count?: number
  warnAt?: number
  dangerAt?: number
}

export const TabsTriggerWithBadge = React.forwardRef<
  React.ElementRef<typeof RTabs.Trigger>,
  TabsTriggerWithBadgeProps
>(({ count, warnAt, dangerAt, children, className, ...props }, ref) => (
  <TabsTrigger
    ref={ref}
    className={cn('justify-center', className)}
    {...props}
  >
    {children}
    {count != null && count > 0 ? (
      <Badge tone={tabBadgeTone(count, warnAt ?? Infinity, dangerAt ?? Infinity)}>
        {count}
      </Badge>
    ) : null}
  </TabsTrigger>
))
TabsTriggerWithBadge.displayName = 'TabsTriggerWithBadge'
