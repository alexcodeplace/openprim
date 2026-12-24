import type { Attributes } from '@openprim/blocks'
import { textAt } from './values'

/* A look with a name, such as an outlined button, is one of the classes of a block. */

const STYLE = 'is-style-'
const classesOf = (values: Attributes): readonly string[] => textAt(values, 'className').split(/\s+/).filter(Boolean)

/** The name of the look. Empty for the usual one, which the content may also call `default`. */
export const styleOf = (values: Attributes): string => {
  const name = classesOf(values).find((one) => one.startsWith(STYLE))?.slice(STYLE.length) ?? ''
  return name === 'default' ? '' : name
}

/** What `setValues` needs for another look. An empty name is the usual one. The other classes stay. */
export const withStyle = (values: Attributes, name: string): { readonly className: string | undefined } => ({
  className: [...classesOf(values).filter((one) => !one.startsWith(STYLE)), ...(name ? [`${STYLE}${name}`] : [])].join(' ') || undefined,
})
