import { Extension, InputRule } from '@tiptap/core'
import { Fragment } from '@tiptap/pm/model'
import { fieldNodeName, nodeName } from '../document/names'
import { enterBlock } from '../editing/block-selection'
import { lineIn } from './nodes'

const LINE = fieldNodeName('core/paragraph', 'content')

/** Three hyphens in an empty line make a separator. Backspace right after it brings them back. */
export const separatorRule = Extension.create({
  name: 'separatorRule',
  addInputRules: () => [new InputRule({
    find: /^---$/,
    handler: ({ state, range }) => {
      const { tr, schema } = state
      const $from = tr.doc.resolve(range.from)
      if ($from.parent.type.name !== LINE || range.to < $from.end()) return null
      const [paragraph, holder] = [$from.node(-1), $from.node(-2)]
      const line = lineIn(holder.type)
      const made = schema.nodes[nodeName('core/separator')]!.create()
      const index = $from.index(-2)
      if (!line || !holder.canReplace(index, index + 1, Fragment.from([made, line]))) return null
      const start = $from.before(-1)
      tr.replaceWith(start, start + paragraph.nodeSize, [made, line])
      enterBlock(tr, start + made.nodeSize)
    },
  })],
})
