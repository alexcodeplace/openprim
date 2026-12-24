import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import type { BlockDocument } from '../document/block-document'
import { isField } from '../document/names'

/** The words behind a "/" while the list of blocks is open, and where they stand with it. */
export interface Asked {
  readonly from: number
  readonly to: number
  readonly words: string
}

const askedKey = new PluginKey<Asked | null>('askedBlock')
export const askedBlock = (state: EditorState): Asked | null => askedKey.getState(state) ?? null

/** Closes the list. What somebody typed stays in the text. */
export const closeBlockList = ({ state, view }: Editor): void => {
  if (askedBlock(state)) view.dispatch(state.tr.setMeta(askedKey, null))
}

const LONGEST = 32
/** Tab is not one of them: it leaves the text, as everywhere. */
const LIST_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Enter'])

/** A "/" in an empty paragraph opens the list. Everywhere else it is only a sign. */
export const slashList = (texts: BlockDocument, useKey: (key: string) => boolean) => Extension.create({
  name: 'slashList',
  // Before the keys that split a line or leave a list.
  priority: 1000,

  addProseMirrorPlugins() {
    const { editor } = this
    return [new Plugin<Asked | null>({
      key: askedKey,
      state: {
        init: () => null,
        apply(tr, asked) {
          const told = tr.getMeta(askedKey) as Asked | null | undefined
          if (told !== undefined) return told
          if (!asked) return null
          const { $from, empty } = tr.selection
          const from = tr.mapping.map(asked.from, -1)
          // The end of what was typed, not the cursor: that can go back into the word.
          const to = tr.mapping.map(asked.to)
          const start = $from.start()
          if (!empty || !isField($from.parent) || from < start || to > $from.end() || $from.pos <= from || $from.pos > to) return null
          const text = $from.parent.textBetween(from - start, to - start, undefined, '\ufffc')
          if (!text.startsWith('/') || text.length > LONGEST || /^\/\s|\ufffc/.test(text)) return null
          return { from, to, words: text.slice(1) }
        },
      },
      props: {
        handleTextInput(view, from, to, typed) {
          if (typed !== '/' || view.composing) return false
          const { $from } = view.state.selection
          const block = $from.depth > 0 ? $from.node(-1) : null
          if (!block || !isField($from.parent) || $from.parent.content.size > 0 || !texts.writing || texts.of(block) !== texts.writing) return false
          view.dispatch(view.state.tr.insertText('/', from, to).setMeta(askedKey, { from, to: from + 1, words: '' } satisfies Asked))
          return true
        },
        handleKeyDown(view, event) {
          if (event.isComposing || !askedBlock(view.state)) return false
          if (event.key === 'Escape') {
            // A dialog around the text also listens for this key.
            event.stopPropagation()
            closeBlockList(editor)
            return true
          }
          return LIST_KEYS.has(event.key) && !event.shiftKey && useKey(event.key)
        },
        handleDOMEvents: {
          blur() {
            closeBlockList(editor)
            return false
          },
        },
      },
    })]
  },
})
