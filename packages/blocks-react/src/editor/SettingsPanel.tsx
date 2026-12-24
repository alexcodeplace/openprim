import type { Editor } from '@tiptap/core'
import { chosenBlocks } from '../editing/block-selection'
import { SharedSettings } from '../supports/settings'
import { setValues } from './actions'
import { useEditorNow, useShell } from './shell'
import { titleOf } from './titles'

/** The settings of the selected block: its own first, then the ones that many blocks share. */
export function SettingsPanel({ editor }: { editor: Editor }) {
  const { texts, words, host } = useShell()
  const { selection } = useEditorNow(editor)
  const { start, nodes, depth } = chosenBlocks(selection)
  const [node] = nodes
  if (!node || nodes.length > 1) return <p className="blocks-none">{nodes.length > 1 ? words.severalBlocks(nodes.length) : words.nothingSelected}</p>
  const known = texts.of(node)
  const { Settings } = known ?? {}
  const box = depth > 0 ? selection.$from.node(depth - 1) : null
  const ChildSettings = box && known ? texts.of(box)?.ChildSettings : undefined
  const props = { values: texts.valuesOf(node), setValues: (change: Parameters<typeof setValues>[2]) => setValues(editor, start, change) }
  return (
    <>
      <p className="blocks-panel-title">{titleOf(node, texts, words)}</p>
      {!known ? <p className="blocks-none">{words.closedHint}</p> : null}
      {known && !Settings && !ChildSettings && known.type.supports.every((support) => support === 'align' || support === 'textAlign') ? <p className="blocks-none">{words.noSettings}</p> : null}
      {/* Another block starts with fresh fields. */}
      <div key={`${start} ${node.type.name}`} className="blocks-settings">
        {Settings ? <Settings {...props} host={host} readOnly={false} editor={editor} /> : null}
        {box && ChildSettings ? <ChildSettings {...props} around={texts.valuesOf(box)} host={host} readOnly={false} editor={editor} /> : null}
        {known ? <SharedSettings type={known.type} {...props} /> : null}
      </div>
    </>
  )
}
