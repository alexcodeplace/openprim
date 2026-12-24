import { readClasses } from '../../html/index.js'
import { valueAt } from '../../supports/index.js'
import type { Attributes, BlockType } from '../../types.js'
import { isRecord, markerBlock } from './marker-block.js'

const MODIFIED = 'wp-block-post-date__modified-date'

/** Older versions always show the date of the post, or that of its last change, without a word about it in `metadata`. */
function older(attributes: Attributes): Attributes | null {
  const { displayType, ...others } = attributes
  const bindings = valueAt(attributes, 'metadata', 'bindings')
  const isBound = isRecord(bindings) && bindings.datetime !== undefined
  if (typeof attributes.datetime === 'string' && attributes.datetime !== '') return displayType === undefined ? null : others
  if (isBound) return null
  const isModified = displayType === 'modified'
  const classes = readClasses(typeof others.className === 'string' ? others.className : undefined)
  return {
    ...others,
    metadata: {
      ...(isRecord(others.metadata) && others.metadata),
      bindings: { ...(isRecord(bindings) && bindings), datetime: { source: 'core/post-data', args: { field: isModified ? 'modified' : 'date' } } },
    },
    ...(isModified && { className: [...new Set([...classes, MODIFIED])].join(' ') }),
  }
}

/** A date: a fixed one in `datetime`, or one of the post through `metadata.bindings`. */
export const postDate: BlockType = markerBlock({
  name: 'core/post-date',
  defaults: { isLink: false },
  order: ['datetime', 'format', 'isLink'],
  supports: ['textAlign', 'anchor', 'className', 'color', 'typography', 'spacing', 'border'],
  older,
})
