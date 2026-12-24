import type { BlockType } from '../types.js'

/** The place of the notes. The notes themselves are not in the content: the app keeps them, and fills the block. */
export const footnotes: BlockType = {
  name: 'core/footnotes',
  group: 'text',
  defaults: {},
  fields: [],
  order: [],
  supports: ['anchor', 'className', 'color', 'typography', 'spacing', 'border', 'shadow'],
  dynamic: true,
  read: (block) => (block.parts.join('').trim() === '' ? { values: block.attributes, fields: {}, children: [] } : null),
  write: ({ values }) => ({ attributes: values, parts: [] }),
}
