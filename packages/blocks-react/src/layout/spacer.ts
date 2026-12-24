import type { Attributes, Json } from '@openprim/blocks'
import { spacer } from '@openprim/blocks/layout'
import type { ResolvedPos } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { changeValues } from '../editing/commands'
import { changeAt, textAt } from '../supports/values'
import { kindOf } from './make'
import { SPACER, valuesIn, type Found } from './nodes'

/* In a row, a space is as wide as its place there says, and WordPress sets its own width to nothing. Everywhere else it has a height. */

/** Whether the block at this place stands in a row. */
export const isInRow = ($at: ResolvedPos): boolean => $at.depth > 1 && kindOf(valuesIn($at.node(-1))) === 'row'

/** How wide it is in a row. Without a size of its place, its own width counts. */
export const widthOf = (values: Attributes): string => textAt(values, 'style', 'layout', 'flexSize') || textAt(values, 'width')

/** What `setValues` needs for another width in a row. */
export function withWidth(values: Attributes, width: string): { readonly [name: string]: Json | undefined } {
  const stretch = textAt(values, 'style', 'layout', 'selfStretch')
  const { style } = changeAt(values, ['style', 'layout', 'flexSize'], width || undefined)
  return {
    width: width ? '0px' : undefined,
    ...changeAt(style === undefined ? {} : { style }, ['style', 'layout', 'selfStretch'], width ? (stretch === 'fixedNoShrink' ? stretch : 'fixed') : undefined),
  }
}

/** A new space in a row is as wide as it would be high anywhere else. */
export function wideInRow(tr: Transaction, { node, start }: Found, box: Found): void {
  const values = valuesIn(node)
  if (node.type.name !== SPACER || kindOf(valuesIn(box.node)) !== 'row' || widthOf(values)) return
  changeValues(tr, start, { height: undefined, ...withWidth(values, textAt({ ...spacer.defaults, ...values }, 'height')) })
}
