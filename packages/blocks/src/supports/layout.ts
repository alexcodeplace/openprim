import type { Block } from '../types.js'
import type { Setting } from './setting.js'
import { presetName, valueAt } from './values.js'

/** `layout` stands only in the marker. The page gets it as classes, from `layoutClasses`. */
export const layout: Setting = {}

/** What a marker can say. WordPress has no styles for another word. */
const TYPES: ReadonlyMap<unknown, string> = new Map([['default', 'flow'], ['constrained', 'constrained'], ['flex', 'flex'], ['grid', 'grid']])

/** How the children of these blocks stand when the marker does not say it. */
const USUAL: ReadonlyMap<string, string> = new Map([
  ['core/buttons', 'flex'],
  ['core/column', 'flow'],
  ['core/columns', 'flex'],
  ['core/cover', 'flow'],
  ['core/details', 'flow'],
  ['core/gallery', 'flex'],
  ['core/group', 'flow'],
  ['core/query', 'flow'],
  ['core/quote', 'flow'],
  ['core/social-links', 'flex'],
  ['core/terms-query', 'flow'],
])

/** The classes that tell the styles of a page how the children of this block stand. */
export function layoutClasses(block: Block): string[] {
  const { name, attributes } = block
  if (name === null) return []
  const said = valueAt(attributes, 'layout', 'type')
  const inherits = valueAt(attributes, 'layout', 'inherit') === true || valueAt(attributes, 'layout', 'contentSize') !== undefined
  const type = said === undefined ? (inherits ? 'constrained' : USUAL.get(name)) : TYPES.get(said)
  if (type === undefined) return []

  const classes = [`is-layout-${type}`, `wp-block-${name.replace(/^core\//, '').replace('/', '-')}-is-layout-${type}`]
  const orientation = presetName(valueAt(attributes, 'layout', 'orientation'))
  const justification = presetName(valueAt(attributes, 'layout', 'justifyContent'))
  if (orientation) classes.push(`is-${orientation}`)
  if (justification) classes.push(`is-content-justification-${justification}`)
  if (valueAt(attributes, 'layout', 'flexWrap') === 'nowrap') classes.push('is-nowrap')
  return classes
}
