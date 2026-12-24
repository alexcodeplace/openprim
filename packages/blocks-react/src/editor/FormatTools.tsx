import { DropdownMenuCheckboxItem } from '@openprim/ui-primitives'
import { isMarkActive, type Editor } from '@tiptap/core'
import type { FormatName } from '../document/formats'
import { focusText } from '../editing/focus'
import { ToolButton, ToolGroup, ToolMenu } from '../parts/tools'
import * as actions from './actions'
import { ariaKeys } from './key-names'
import { BoldIcon, FormattingIcon, ItalicIcon, LinkIcon } from './icons'
import { useShell } from './shell'

const MORE = ['strikethrough', 'inlineCode', 'subscript', 'superscript', 'highlight', 'keyboardKey'] as const satisfies readonly FormatName[]

/** Bold, links and the like, while the cursor is in a text that takes them. */
export function FormatTools({ editor, onHighlight }: { editor: Editor; onHighlight(): void }) {
  const shell = useShell()
  const { words, openLink } = shell
  const { state } = editor
  const { $from } = state.selection
  if (!$from.parent.inlineContent || !$from.parent.type.allowsMarkType(state.schema.marks.bold!)) return null
  const has = (format: FormatName) => isMarkActive(state, format)
  const toggle = (format: FormatName) => {
    actions.toggleFormat(editor, shell, format)
    editor.view.focus()
  }
  return (
    <ToolGroup>
      <ToolButton label={words.bold} icon={BoldIcon} pressed={has('bold')} aria-keyshortcuts={ariaKeys('bold')} onClick={() => toggle('bold')} />
      <ToolButton label={words.italic} icon={ItalicIcon} pressed={has('italic')} aria-keyshortcuts={ariaKeys('italic')} onClick={() => toggle('italic')} />
      {$from.parent.type.allowsMarkType(state.schema.marks.link!)
        ? <ToolButton label={words.link} icon={LinkIcon} pressed={has('link')} aria-keyshortcuts={ariaKeys('link')} onClick={() => openLink()} />
        : null}
      <ToolMenu label={words.moreFormatting} icon={FormattingIcon} afterwards={() => focusText(editor)}>
        {MORE.map((format) => (
          <DropdownMenuCheckboxItem key={format} checked={has(format)} onSelect={() => (format === 'highlight' ? onHighlight() : toggle(format))}>
            {words[format]}
          </DropdownMenuCheckboxItem>
        ))}
      </ToolMenu>
    </ToolGroup>
  )
}
