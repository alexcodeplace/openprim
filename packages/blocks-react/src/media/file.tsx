import type { BlockContent } from '@openprim/blocks'
import { mediaAddress } from '@openprim/blocks/media'
import { Switch } from '@openprim/ui-primitives'
import { Extension } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import type { ComponentType } from 'react'
import { fieldNodeName, holdsBlocks, isField, nodeName } from '../document/names'
import { hasWords } from '../editing/commands'
import { change } from '../editing/history'
import { SettingsGroup, textAt, ToolButton, useShell } from '../parts'
import type { BlockPartProps, BlockViewProps, FileKind, HostFile } from '../types'
import { Choice, Flag, NumberSetting } from './fields'
import { asHtml, fillBlock, given, idOf, isPdf, nameOf, useKnownFile, type Change, type Picked } from './files'
import { CopyAddressIcon, FileIcon, ReplaceIcon } from './icons'
import { MediaSource, openSource } from './source'
import type { MediaBlockTexts } from './texts'

const NAME = 'core/file'
const LEAST_HEIGHT = 200
const MOST_HEIGHT = 2000

/** The button says with it which link it belongs to, so there may be only one of each on a page. */
const newId = () => `wp-block-file--media-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

const valuesOf = (file: HostFile): Change => ({
  id: idOf(file),
  href: file.url,
  fileId: newId(),
  displayPreview: isPdf(file) || undefined,
  previewHeight: undefined,
  textLinkHref: undefined,
})

/** Everything that no other block here takes. */
export const fromAnyFile = (words: MediaBlockTexts) => (file: HostFile, kind: FileKind): BlockContent | null => (
  kind === 'file' && mediaAddress(file.url)
    ? { values: given(valuesOf(file)), fields: { fileName: asHtml(nameOf(file)), downloadButtonText: asHtml(words.download) }, children: [] }
    : null
)

export const fileView = (words: MediaBlockTexts): ComponentType<BlockViewProps> => function FileView(view) {
  const { values, editor, position, content } = view
  const { texts } = useShell()
  const href = mediaAddress(values.href)
  const pick = (picked: Picked | undefined, at: number) => {
    const node = editor.state.doc.nodeAt(at)
    if (!picked || !node) return
    // The name is that of the new file. The words on the button stay when there are some.
    const hasButton = texts.contentOf(node).fields.downloadButtonText
    fillBlock(editor, texts, at, valuesOf(picked.file), { fileName: asHtml(nameOf(picked.file)), ...(hasButton ? {} : { downloadButtonText: asHtml(words.download) }) })
  }
  return (
    <div className="blocks-file" data-empty={href ? undefined : ''} data-button={values.showDownloadButton === false ? 'none' : undefined}>
      <MediaSource
        view={view}
        name={NAME}
        words={words}
        title={href ? words.replaceFile : words.chooseFile}
        icon={FileIcon}
        isEmpty={!href}
        kinds={['file']}
        onPick={([picked], at) => pick(picked, at)}
        onReset={() => fillBlock(editor, texts, position(), {
          id: undefined, href: undefined, fileId: undefined, textLinkHref: undefined, displayPreview: undefined, previewHeight: undefined,
        }, { fileName: '' })}
      >
        {/* The file itself stays out of the editor: it can be a page with scripts. */}
        {href && values.displayPreview === true ? <p className="blocks-file-preview"><FileIcon />{words.previewHere}</p> : null}
      </MediaSource>
      {content}
    </div>
  )
}

export const fileToolbar = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function FileToolbar({ values, editor }) {
  const { say, words: common } = useShell()
  const href = mediaAddress(values.href)
  const copy = async () => {
    try {
      // The address of the page completes one without a host.
      await navigator.clipboard.writeText(Object.assign(document.createElement('a'), { href }).href)
      say(words.saidAddressCopied)
    } catch {
      say(common.saidCopyFailed)
    }
  }
  return (
    <>
      <ToolButton label={href ? words.replaceFile : words.chooseFile} icon={ReplaceIcon} onClick={() => openSource(editor, NAME)} />
      {href ? <ToolButton label={words.copyAddress} icon={CopyAddressIcon} onClick={() => void copy()} /> : null}
    </>
  )
}

export const fileSettings = (words: MediaBlockTexts): ComponentType<BlockPartProps> => function FileSettings({ values, setValues }) {
  const { words: common } = useShell()
  const file = useKnownFile(values.id)
  const part = { values, setValues }
  const href = textAt(values, 'href')
  const leadsTo = textAt(values, 'textLinkHref') || href
  const page = mediaAddress(file?.page)
  return (
    <>
      <SettingsGroup title={words.file} isOpen>
        {page || leadsTo !== href ? (
          <Choice
            label={words.nameLeadsTo}
            value={leadsTo}
            options={{ [href]: words.linkToTheFile, ...(page ? { [page]: words.linkToPage } : {}) }}
            onChange={(next) => setValues({ textLinkHref: next === href ? undefined : next })}
          />
        ) : null}
        <Switch label={common.linkNewTab} checked={values.textLinkTarget === '_blank'} onCheckedChange={(isOn) => setValues({ textLinkTarget: isOn ? '_blank' : undefined })} />
        <Flag name="showDownloadButton" label={words.showButton} isUsual {...part} />
      </SettingsGroup>
      {values.displayPreview !== undefined || isPdf({ url: href }) ? (
        <SettingsGroup title={words.pdf} isOpen>
          <Switch label={words.showPreview} hint={words.showPreviewHint} checked={values.displayPreview === true} onCheckedChange={(isOn) => setValues({ displayPreview: isOn })} />
          {values.displayPreview === true ? (
            <NumberSetting label={words.previewHeight} value={values.previewHeight} least={LEAST_HEIGHT} most={MOST_HEIGHT} onChange={(previewHeight) => setValues({ previewHeight })} />
          ) : null}
        </SettingsGroup>
      ) : null}
    </>
  )
}

/** Backspace below a file goes to its name, and takes nothing away. */
export const fileKeys = Extension.create({
  name: 'fileKeys',
  addKeyboardShortcuts() {
    const { editor } = this
    return {
      Backspace: () => {
        const { selection } = editor.state
        const { $from } = selection
        if (!editor.isEditable || !(selection instanceof TextSelection) || !selection.empty || $from.parentOffset > 0 || !isField($from.parent)) return false
        const depth = $from.depth - 1
        const [index, holder] = [$from.index(depth - 1), $from.node(depth - 1)]
        if ($from.index(depth) > 0 || !holdsBlocks(holder) || index === 0) return false
        const before = holder.child(index - 1)
        const [name] = before.children
        // A line without words goes away first, as below every other block.
        if (before.type.name !== nodeName(NAME) || name?.type.name !== fieldNodeName(NAME, 'fileName') || !before.attrs.values.href || !hasWords($from.node(depth))) return false
        change(editor, (tr) => tr.setSelection(TextSelection.create(tr.doc, $from.before(depth) - before.nodeSize + 2)))
        return true
      },
    }
  },
})
