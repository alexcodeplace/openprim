import type { Attributes, BlockType } from '@openprim/blocks'
import { code as codeType, heading as headingType, listItem } from '@openprim/blocks/text'
import { Extension, InputRule, markInputRule } from '@tiptap/core'
import { Fragment, type Node as DocumentNode, type Schema } from '@tiptap/pm/model'
import { childrenNodeName, fieldNodeName, nodeName } from '../document/names'
import { enterBlock } from '../editing/block-selection'
import { sharedValues } from './turns'

const PARAGRAPH = 'core/paragraph'

/** A new block with this text in its first field, or `children` and an empty field behind them. `null` when the editor does not have it. */
function blockOf(schema: Schema, name: string, values: Attributes, parts: readonly (DocumentNode | null | undefined)[]): DocumentNode | null {
  const type = schema.nodes[nodeName(name)]
  if (!type || parts.some((part) => !part)) return null
  const inside = Fragment.from(parts as readonly DocumentNode[])
  return type.validContent(inside) ? type.create({ values, origin: null }, inside) : null
}

const field = (schema: Schema, name: string, words?: Fragment, key = 'content'): DocumentNode | null => (
  schema.nodes[fieldNodeName(name, key)]?.createChecked(null, words) ?? null
)
const children = (schema: Schema, name: string, block?: DocumentNode | null): DocumentNode | null => (
  block === null ? null : schema.nodes[childrenNodeName(name)]?.createChecked(null, block) ?? null
)

type Make = (schema: Schema, words: Fragment, typed: string, paragraph: DocumentNode) => DocumentNode | null

/** The settings of the paragraph that the new block can have, too. */
const kept = (paragraph: DocumentNode, type: BlockType): Attributes => sharedValues({ name: PARAGRAPH, values: paragraph.attrs.values as Attributes }, type)

const heading: Make = (schema, words, typed, paragraph) => {
  const values = kept(paragraph, headingType)
  const level = typed.trim().length
  return blockOf(schema, 'core/heading', level === 2 ? values : { level, ...values }, [field(schema, 'core/heading', words)])
}

const list = (values: Attributes): Make => (schema, words, _, paragraph) => blockOf(schema, 'core/list', values, [
  children(schema, 'core/list', blockOf(schema, 'core/list-item', kept(paragraph, listItem), [field(schema, 'core/list-item', words), children(schema, 'core/list-item')])),
])

const quote: Make = (schema, words, _, paragraph) => blockOf(schema, 'core/quote', {}, [
  children(schema, 'core/quote', blockOf(schema, PARAGRAPH, paragraph.attrs.values as Attributes, [field(schema, PARAGRAPH, words)])),
  field(schema, 'core/quote', undefined, 'citation'),
])

const code: Make = (schema, words, _, paragraph) => (words.size > 0 ? null : blockOf(schema, 'core/code', kept(paragraph, codeType), [field(schema, 'core/code')]))

const RULES: readonly (readonly [typed: RegExp, make: Make])[] = [
  [/^#{1,6}\s$/, heading],
  [/^[-*]\s$/, list({})],
  [/^1[.)]\s$/, list({ ordered: true })],
  [/^>\s$/, quote],
  [/^```$/, code],
]

/** What makes another block of a paragraph when somebody types it at the beginning. Backspace right after it takes that back. */
export const typingRules = Extension.create({
  name: 'typingRules',
  addInputRules() {
    const inlineCode = this.editor.schema.marks.inlineCode
    return [
      ...RULES.map(([find, make]) => new InputRule({
        find,
        handler: ({ state, range, match }) => {
          const { tr, schema } = state
          const $from = tr.doc.resolve(range.from)
          if ($from.parent.type.name !== fieldNodeName(PARAGRAPH, 'content')) return null
          const [paragraph, holder] = [$from.node(-1), $from.node(-2)]
          const made = make(schema, $from.parent.content.cut(range.to - $from.start()), match[0], paragraph)
          const index = $from.index(-2)
          if (!made || !holder.canReplaceWith(index, index + 1, made.type)) return null
          const start = $from.before(-1)
          tr.replaceWith(start, start + paragraph.nodeSize, made)
          enterBlock(tr, start)
        },
      })),
      ...(inlineCode ? [markInputRule({ find: /(?<!`)`([^`]+)`$/, type: inlineCode })] : []),
    ]
  },
})
