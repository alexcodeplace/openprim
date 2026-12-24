import { Mark, type Extensions } from '@tiptap/core'
import type { Mark as DocumentMark } from '@tiptap/pm/model'
import { shownAttributes } from './shown'

/** What words in a line can get from the toolbar, with the tags it is read from. A new one is written with the first tag. */
export const FORMATS = {
  link: ['a'],
  bold: ['strong', 'b'],
  italic: ['em', 'i'],
  strikethrough: ['s', 'del', 'strike'],
  inlineCode: ['code'],
  subscript: ['sub'],
  superscript: ['sup'],
  highlight: ['mark'],
  keyboardKey: ['kbd'],
} as const

export type FormatName = keyof typeof FORMATS
export const KEPT_TAG = 'keptTag'
/** For a field that is a link as a whole. */
export const MARKS_IN_LINK = [KEPT_TAG, ...Object.keys(FORMATS).filter((name) => name !== 'link')].join(' ')

const FORMAT_OF = new Map<string, FormatName>(
  (Object.keys(FORMATS) as FormatName[]).flatMap((format) => FORMATS[format].map((tag) => [tag, format] as const)),
)

/** Other tags that only say something about the words in them. They are kept, and the editor draws them. */
const SPEAKING = new Set(['abbr', 'acronym', 'bdi', 'bdo', 'big', 'cite', 'data', 'dfn', 'font', 'ins', 'q', 'samp', 'small', 'span', 'time', 'tt', 'u', 'var'])

/** The mark for a tag. `null` when the tag has to stay in one piece. */
export const markNameOf = (tag: string): FormatName | typeof KEPT_TAG | null => FORMAT_OF.get(tag) ?? (SPEAKING.has(tag) ? KEPT_TAG : null)

export interface TagAttributes {
  readonly tag: string
  readonly attributes: Readonly<Record<string, string>>
}

export const tagOf = (mark: DocumentMark): TagAttributes => mark.attrs as TagAttributes

function tagMark(name: string, tag: string, more: { inclusive?: boolean; excludes?: string } = {}) {
  return Mark.create({
    name,
    ...more,
    addAttributes: () => ({
      tag: { default: tag, rendered: false },
      attributes: { default: {}, rendered: false },
    }),
    renderHTML: ({ mark }) => [tagOf(mark).tag, shownAttributes(tagOf(mark).attributes), 0],
  })
}

export const formatMarks = (): Extensions => [
  // Words written behind a link do not belong to it.
  tagMark('link', 'a', { inclusive: false }),
  // Several can stand around the same words.
  tagMark(KEPT_TAG, 'span', { excludes: '' }),
  ...(Object.keys(FORMATS) as FormatName[]).filter((name) => name !== 'link').map((name) => tagMark(name, FORMATS[name][0])),
]
