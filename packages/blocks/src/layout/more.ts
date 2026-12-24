import type { BlockType } from '../types.js'

/** The words stand in a comment, so nothing in them may end it, or begin a marker. */
const inComment = (words: unknown): string => (typeof words === 'string' ? words.replace(/-+(?=!?>)|<+(?=!--)/g, '') : '')

export const more: BlockType = {
  name: 'core/more',
  group: 'layout',
  defaults: { customText: '', noTeaser: false },
  order: ['customText', 'noTeaser'],
  fields: [],
  supports: [],
  read: ({ attributes, parts }) => (parts.includes(null) ? null : { values: attributes, fields: {}, children: [] }),
  write({ values }) {
    const words = inComment(values.customText)
    return {
      attributes: { ...values, customText: words },
      parts: [`<!--more${words && ` ${words}`}-->${values.noTeaser === true ? '\n<!--noteaser-->' : ''}`],
    }
  },
}
