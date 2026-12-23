import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cn } from './cva'

type SpaceToken = '1' | '2' | '3' | '4' | '5' | '6' | '8' | '10' | '12'
type Columns = 1 | 2 | 3
type CSSVars = React.CSSProperties & Record<`--${string}`, string>

export interface GridProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'style'> {
  asChild?: boolean
  gap?: SpaceToken
  columns?: Columns
  style?: React.CSSProperties
}

// An element can't ask for its own width with `@md:`, only for the width around it. So the column's minimum does it: the whole
// width below `--container-md`, a half below `--container-lg`, then a third. 2.01 and 3.01 leave room for rounding.
// `:where` lets a class of the app win.
const columnsClass: Record<Columns, string> = {
  1: '[:where(&)]:grid-cols-1',
  2: '[:where(&)]:grid-cols-[repeat(auto-fill,minmax(max((100%_-_var(--grid-gap))/2.01,min(100%,(var(--container-md)_-_100%)*999)),1fr))]',
  3: '[:where(&)]:grid-cols-[repeat(auto-fill,minmax(max((100%_-_2*var(--grid-gap))/3.01,min((100%_-_var(--grid-gap))/2.01,(var(--container-lg)_-_100%)*999),min(100%,(var(--container-md)_-_100%)*999)),1fr))]',
}

export const Grid = React.forwardRef<HTMLDivElement, GridProps>(
  ({ asChild, className, gap = '4', columns = 3, style, ...props }, ref) => {
    const Comp = asChild ? Slot : 'div'
    const gridStyle: CSSVars = {
      '--grid-gap': `var(--openprim-space-${gap})`,
      gap: 'var(--grid-gap)',
      minWidth: 0,
      ...style,
    }

    return (
      <Comp
        ref={ref}
        className={cn('@container grid min-w-0', columnsClass[columns], className)}
        style={gridStyle}
        {...props}
      />
    )
  },
)

Grid.displayName = 'Grid'
