import { Extension } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import { Plugin, type EditorState, type Transaction } from '@tiptap/pm/state'
import { lookAround } from './accordion'
import { widthAround } from './columns'
import { ACCORDION, around, COLUMN, COLUMNS, GROUP, inside, ITEM, SPACER, type Found } from './nodes'
import { wideInRow } from './spacer'

/* A new entry of an accordion, a new column and a new space in a row fit to what is around them, whichever key or list they come from. */

const HOLDERS: ReadonlyMap<string, typeof lookAround> = new Map([[ACCORDION, lookAround], [COLUMNS, widthAround], [GROUP, wideInRow]])
const PARTS: ReadonlySet<string> = new Set([ITEM, COLUMN, SPACER])
const isPart = (node: DocumentNode): boolean => PARTS.has(node.type.name)

/** The parts that were there before, and where they are now. */
function partsBefore(transactions: readonly Transaction[], old: EditorState): (part: Found) => boolean {
  const nodes = new Set<DocumentNode>()
  const starts = new Set<number>()
  old.doc.descendants((node, position) => {
    if (isPart(node)) {
      nodes.add(node)
      let start: number | null = position
      for (const { mapping } of transactions) {
        const mapped: { pos: number; deletedAfter: boolean } | null = start === null ? null : mapping.mapResult(start, 1)
        start = mapped && !mapped.deletedAfter ? mapped.pos : null
      }
      if (start !== null) starts.add(start)
    }
    return !node.inlineContent
  })
  return ({ node, start }) => nodes.has(node) || starts.has(start)
}

function fitNew(transactions: readonly Transaction[], old: EditorState, now: EditorState): Transaction | null {
  if (old.doc === now.doc || transactions.some(isHistoryTransaction)) return null
  const { tr } = now
  let wasThere: ((part: Found) => boolean) | null = null
  now.doc.descendants((node, start) => {
    const fit = HOLDERS.get(node.type.name)
    const parts = fit ? inside({ node, start }).filter((part) => isPart(part.node)) : []
    // What was read from a text says itself what it is.
    if (fit && parts.some((part) => part.node.attrs.origin === null)) {
      const isOld = (wasThere ??= partsBefore(transactions, old))
      const chosen = around(old.selection.$from, ITEM, COLUMN)?.node
      parts.forEach((part, index) => {
        if (part.node.attrs.origin !== null || isOld(part)) return
        const beside = parts.find((other) => other.node === chosen) ?? parts.slice(0, index).reverse().find(isOld) ?? parts.slice(index).find(isOld) ?? null
        fit(tr, part, { node, start }, beside)
      })
    }
    return !node.inlineContent
  })
  return tr.docChanged ? tr : null
}

export const newcomers = Extension.create({
  name: 'layoutNewcomers',
  addProseMirrorPlugins: () => [new Plugin({ appendTransaction: fitNew })],
})
