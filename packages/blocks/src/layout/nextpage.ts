import type { BlockType } from '../types.js'

export const nextpage: BlockType = {
  name: 'core/nextpage',
  group: 'layout',
  defaults: {},
  order: [],
  fields: [],
  supports: [],
  read: ({ attributes, parts }) => (parts.includes(null) ? null : { values: attributes, fields: {}, children: [] }),
  write: ({ values }) => ({ attributes: values, parts: ['<!--nextpage-->'] }),
}
