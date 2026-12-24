import { closeBlock, type Attributes, type Block, type BlockContent, type BlockType, type Json } from '@openprim/blocks'
import {
  commentAuthorName, commentContent, commentDate, commentEditLink, commentReplyLink, commentTemplate, comments, commentsPagination,
  commentsPaginationNext, commentsPaginationNumbers, commentsPaginationPrevious, commentsTitle, postCommentsForm, postDate, postExcerpt,
  postFeaturedImage, postTemplate, postTitle, query, queryNoResults, queryPagination, queryPaginationNext, queryPaginationNumbers,
  queryPaginationPrevious, termName, termTemplate,
} from '@openprim/blocks/dynamic'
import { Extension } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import { NodeSelection, Plugin, type EditorState, type Transaction } from '@tiptap/pm/state'
import { nodeName } from '../../document/names'
import { box } from '../../editing/boxes'
import { valueAt } from '../../parts'

/* What stands in a new loop, and the number that every loop has. */

export const make = (type: BlockType, content: Partial<BlockContent> = {}): Block => closeBlock(type, { values: {}, fields: {}, children: [], ...content })

/** The date of the post, or that of its last change. */
export const boundTo = (field: 'date' | 'modified'): Attributes => ({ source: 'core/post-data', args: { field } })
export const dateOf = (field: 'date' | 'modified'): Attributes => ({ metadata: { bindings: { datetime: boundTo(field) } } })
export const isDateOf = (field: 'date' | 'modified') => (values: Attributes): boolean => valueAt(values, ['metadata', 'bindings', 'datetime', 'args', 'field']) === field

const small: Partial<BlockContent> = { values: { fontSize: 'small' } }

export const queryPages = (): readonly Block[] => [make(queryPaginationPrevious), make(queryPaginationNumbers), make(queryPaginationNext)]
export const commentPages = (): readonly Block[] => [make(commentsPaginationPrevious), make(commentsPaginationNumbers), make(commentsPaginationNext)]

/** WordPress shows the `placeholder` in the empty paragraph. */
export const nothingFound = (placeholder: string): readonly Block[] => [{ name: 'core/paragraph', attributes: { placeholder }, parts: ['\n<p></p>\n'], children: [] }]

const PIECES = {
  title: () => make(postTitle, { values: { isLink: true } }),
  date: () => make(postDate, { values: dateOf('date') }),
  excerpt: () => make(postExcerpt),
  image: () => make(postFeaturedImage, { values: { isLink: true } }),
}

/** A loop that shows these of every post. */
export const loopOf = (placeholder: string, ...pieces: readonly (keyof typeof PIECES)[]): readonly Block[] => [
  make(postTemplate, { children: pieces.map((piece) => PIECES[piece]()) }),
  make(queryPagination, { children: queryPages() }),
  make(queryNoResults, { children: nothingFound(placeholder) }),
]

export const termPieces = (): readonly Block[] => [make(termName, { values: { isLink: true } })]
export const termLoop = (): readonly Block[] => [make(termTemplate, { children: termPieces() })]

export const commentPieces = (): readonly Block[] => [
  box('core/columns', {}, '<div class="wp-block-columns">', '</div>', [
    box('core/column', { width: '40px' }, '<div class="wp-block-column" style="flex-basis:40px">', '</div>', [
      { name: 'core/avatar', attributes: { size: 40, style: { border: { radius: '20px' } } }, parts: [], children: [] },
    ]),
    box('core/column', {}, '<div class="wp-block-column">', '</div>', [
      make(commentAuthorName, small),
      box('core/group', { style: { spacing: { margin: { top: '0px', bottom: '0px' } } }, layout: { type: 'flex' } }, '<div class="wp-block-group" style="margin-top:0px;margin-bottom:0px">', '</div>', [
        make(commentDate, small),
        make(commentEditLink, small),
      ]),
      make(commentContent),
      make(commentReplyLink, small),
    ]),
  ]),
]

export const allComments = (): readonly Block[] => [
  make(commentsTitle),
  make(commentTemplate, { children: commentPieces() }),
  make(commentsPagination, { children: commentPages() }),
  make(postCommentsForm),
]

export const newComments = (values: Attributes = {}): Block => make(comments, { values, children: allComments() })

const LOOP = nodeName(query.name)

/** What a new loop says: the posts of the page it stands on, ten at a time. */
const NEW_QUERY: Attributes = { ...(query.defaults.query as Attributes), perPage: 10 }

interface Loop {
  readonly position: number
  readonly node: DocumentNode
}

function loopsIn(document: DocumentNode): Loop[] {
  const loops: Loop[] = []
  document.descendants((node, position) => {
    if (node.type.name === LOOP) loops.push({ position, node })
    return !node.inlineContent
  })
  return loops
}

const idOf = ({ node }: Loop): Json | undefined => valueAt(node.attrs.values as Attributes, ['queryId'])
const count = (loops: readonly Loop[], id: Json | undefined) => loops.filter((loop) => idOf(loop) === id).length

/**
 * Where the copies stand. Of two loops with one number, the one that was there before keeps it, also when the copy comes to
 * stand above it. A loop that only moves has the number once, and numbers that a saved text has twice stay as they are.
 */
function copiesIn(loops: readonly Loop[], known: readonly Loop[], transactions: readonly Transaction[]): Set<number> {
  const stayed = new Set(known.flatMap((loop) => {
    const position = transactions.reduce((at, { mapping }) => mapping.map(at), loop.position)
    return loops.some((now) => now.position === position && idOf(now) === idOf(loop)) ? [position] : []
  }))
  return new Set([...new Set(loops.map(idOf))].flatMap((id) => {
    const more = count(loops, id) - Math.max(1, count(known, id))
    if (id === undefined || more <= 0) return []
    return loops.filter((loop) => idOf(loop) === id && !stayed.has(loop.position)).slice(-more).map(({ position }) => position)
  }))
}

const HOLDERS: ReadonlySet<string> = new Set([LOOP, nodeName(comments.name)])

function countOf(document: DocumentNode, name: string): number {
  let found = 0
  document.descendants((node) => {
    if (node.type.name === name) found += 1
    return !node.inlineContent
  })
  return found
}

/** Where the loop or the comments start that somebody has just added, when the cursor is in them. */
function justAdded(before: DocumentNode, { doc, selection: { $from } }: EditorState): number | null {
  for (let depth = 1; depth <= $from.depth; depth += 1) {
    const { type, attrs } = $from.node(depth)
    if (HOLDERS.has(type.name) && attrs.origin === null && countOf(doc, type.name) > countOf(before, type.name)) return $from.before(depth)
  }
  return null
}

/**
 * The number tells the pages of one loop from those of another. So a new loop gets one, and so does a copy. New loops and
 * comments are selected as a whole: their first text is that of a link, and nobody wants to type there.
 */
export const newLoops = Extension.create({
  name: 'newLoops',
  addProseMirrorPlugins: () => [new Plugin({
    appendTransaction(transactions, before, now) {
      const { doc, tr } = now
      // After undo everything is as it was, with its numbers.
      if (!transactions.some(({ docChanged }) => docChanged) || transactions.some(isHistoryTransaction)) return null
      const loops = loopsIn(doc)
      const copies = copiesIn(loops, loopsIn(before.doc), transactions)
      let last = Math.max(-1, ...loops.map(idOf).filter((id) => typeof id === 'number'))
      for (const loop of loops) {
        const { position, node } = loop
        const values = node.attrs.values as Attributes
        const isUnnumbered = node.attrs.origin === null && idOf(loop) === undefined
        const isUnsaid = node.attrs.origin === null && values.query === undefined
        if (isUnnumbered || copies.has(position)) last += 1
        else if (!isUnsaid) continue
        tr.setNodeAttribute(position, 'values', { ...values, queryId: isUnnumbered || copies.has(position) ? last : idOf(loop), ...(isUnsaid && { query: NEW_QUERY }) })
      }
      const added = justAdded(before.doc, now)
      if (added !== null) tr.setSelection(NodeSelection.create(tr.doc, added))
      return tr.docChanged || added !== null ? tr : null
    },
  })],
})
