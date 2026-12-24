import type { BlockType } from '../types.js'

/** Only the marker says what it is. `iconPictures` has a drawing for each name that the editor offers. */
export const icon: BlockType = {
  name: 'core/icon',
  group: 'media',
  defaults: { flipHorizontal: false, flipVertical: false, rotation: 0 },
  order: ['icon', 'flipHorizontal', 'flipVertical', 'rotation'],
  fields: [],
  supports: ['align', 'anchor', 'ariaLabel', 'className', 'color', 'spacing', 'border', 'shadow', 'dimensions'],
  alignments: ['left', 'center', 'right'],
  sizes: ['width', 'minWidth', 'minHeight'],
  colors: ['text', 'background', 'gradient'],
  dynamic: true,
  read: (block) => (block.parts.join('').trim() === '' ? { values: block.attributes, fields: {}, children: [] } : null),
  write: ({ values }) => ({ attributes: values, parts: [] }),
}
