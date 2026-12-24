import { cn, DirectionProvider, Textarea } from '@openprim/ui-primitives'
import { Extension, type Content, type Editor } from '@tiptap/core'
import { dropCursor } from '@tiptap/pm/dropcursor'
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import { EditorState, type Transaction } from '@tiptap/pm/state'
import { EditorContent, useEditor } from '@tiptap/react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type Ref, type RefObject } from 'react'
import { BlockDocument } from '../document/block-document'
import { documentExtensions } from '../document/schema'
import { besideLine } from '../editing/beside'
import { clipboard } from '../editing/clipboard'
import { countOfShown, isAcross } from '../editing/block-selection'
import { focusText } from '../editing/focus'
import { change as step, redoLast, undoHistory, undoLast } from '../editing/history'
import { freely, lockKeeper } from '../editing/locks'
import { askedBlock, slashList } from '../editing/slash'
import { useOneTabStop } from '../parts/one-tab-stop'
import { ToolButton, ToolGroup } from '../parts/tools'
import { presetsFor, presetStyles } from '../supports/shown'
import { textsFor } from '../texts'
import type { BlockEditorHost, BlockEditorProps, EditorBlock } from '../types'
import * as actions from './actions'
import { blockViews } from './block-view'
import { BlockBar, type BlockBarHandle } from './BlockBar'
import { CompareDialog, HideDialog, LockDialog, PatternDialog, RenameDialog, ShortcutsDialog } from './BlockDialogs'
import { AddList, SlashList, type SlashListHandle } from './BlockList'
import { isUsable } from './choices'
import { CodeDialog } from './CodeDialog'
import { GapAdder } from './GapAdder'
import { HighlightDialog } from './HighlightDialog'
import { hints } from './hints'
import { AddIcon, CloseIcon, CodeIcon, KeysIcon, OverviewIcon, RedoIcon, SettingsIcon, UndoIcon } from './icons'
import { ariaKeys } from './key-names'
import { blockKeyHandler, blockKeys, editorKeyHandler, fieldKeyHandler } from './keys'
import { LineHandle } from './LineHandle'
import { LinkDialog, linkPlace, type LinkPlace } from './LinkDialog'
import { Overview } from './Overview'
import { SettingsPanel } from './SettingsPanel'
import { ShellProvider, useEditorNow, useShell, type EditorDialog, type Panel, type Shell } from './shell'
import { titleOfAll } from './titles'

const NO_HOST: BlockEditorHost = {}

/** The value of the last render, for what runs later than that. */
function useLatest<Value>(value: Value) {
  const latest = useRef(value)
  latest.current = value
  return latest
}

type Opened = { readonly kind: 'link'; readonly place: LinkPlace } | { readonly kind: 'highlight' } | EditorDialog

/** What a dialog is about after a change in the text, such as a picture that arrives. `null` when it is gone. */
function moved(opened: Opened | null, { mapping }: Transaction): Opened | null {
  if (opened && 'position' in opened) {
    const { pos, deleted } = mapping.mapResult(opened.position)
    return deleted ? null : { ...opened, position: pos }
  }
  if (opened?.kind === 'link') {
    const { place } = opened
    const start = mapping.mapResult(place.from)
    const to = place.to === place.from ? start.pos : mapping.map(place.to, -1)
    return start.deletedAcross || (place.to > place.from && to <= start.pos) ? null : { ...opened, place: { ...place, from: start.pos, to } }
  }
  return opened
}

/** Words for a screen reader. The same ones twice are only read again when they were gone in between. */
function useSaid(): readonly [string, (message: string) => void] {
  const [said, setSaid] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const say = useCallback((message: string) => {
    setSaid('')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setSaid(message), 50)
  }, [])
  return [said, say]
}

/** How long an app can take to give back what it got, in milliseconds. */
const ECHO_WAIT = 2000

/** An editor for the blocks that WordPress saves. */
export function BlockEditor({ blocks, dir = 'ltr', className, presets: ownPresets, ...props }: BlockEditorProps) {
  // The list is often made in the render. Only other blocks need another document.
  const names = blocks.map(({ type }) => type.name).join(' ')
  const known = useMemo(() => blocks, [names])
  const presets = useMemo(() => presetsFor(ownPresets), [ownPresets])
  return (
    <DirectionProvider dir={dir}>
      <div className={cn('blocks-editor', className)} dir={dir} style={presetStyles(presets) as CSSProperties}>
        <Editing key={names} {...props} blocks={known} dir={dir} presets={presets} />
      </div>
    </DirectionProvider>
  )
}

interface EditingProps extends Omit<BlockEditorProps, 'className' | 'dir' | 'presets'> {
  readonly blocks: readonly EditorBlock[]
  readonly dir: 'ltr' | 'rtl'
  readonly presets: Shell['presets']
}

function Editing({ value, onValueChange, blocks, host = NO_HOST, presets, texts: ownWords, dir, readOnly = false, 'aria-label': label, 'aria-describedby': describedBy }: EditingProps) {
  const [texts] = useState(() => new BlockDocument(blocks))
  const words = useMemo(() => textsFor(ownWords), [ownWords])
  const [said, sayLater] = useSaid()
  const [urgent, sayNow] = useSaid()
  const [isWriting, setWriting] = useState(false)
  const [opened, setOpened] = useState<Opened | null>(null)
  const [code, setCode] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const bar = useRef<BlockBarHandle>(null)
  const slash = useRef<SlashListHandle>(null)
  const saved = useRef(value)
  /** What went to the app and has not come back yet. */
  const sent = useRef<readonly string[]>([])
  /** Takes the text of the app after all. There while the app holds on to an older one. */
  const giveIn = useRef<(() => void) | null>(null)
  const echoTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const uploads = useRef(new AbortController())
  const change = useLatest(onValueChange)
  const hintId = useId()
  const editorRef = useRef<Editor | null>(null)

  const waitForEcho = useCallback(() => {
    clearTimeout(echoTimer.current)
    if (giveIn.current) echoTimer.current = setTimeout(() => giveIn.current?.(), ECHO_WAIT)
  }, [])
  const endUploads = useCallback(() => {
    uploads.current.abort()
    uploads.current = new AbortController()
  }, [])
  const send = useCallback((next: string) => {
    saved.current = next
    // An app that never gives it back must not fill the memory.
    sent.current = [...sent.current.slice(-99), next]
    waitForEcho()
    change.current(next)
  }, [change, waitForEcho])
  const say = useCallback((message: string, isUrgent = false) => (isUrgent ? sayNow : sayLater)(message), [sayNow, sayLater])
  const closeCode = useRef<() => void>(() => undefined)
  const isCode = useRef(false)
  const shownPanel = useRef<Panel | null>(null)
  const shell: Shell = useMemo(() => ({
    texts, words, host, presets, readOnly, dir, say, setWriting,
    signal: () => uploads.current.signal,
    focusTools() {
      setWriting(false)
      // The tools can be out of the way, and come back with the next render.
      setTimeout(() => bar.current?.focus())
    },
    openLink(isTyped = false) {
      const place = editorRef.current && linkPlace(editorRef.current)
      if (place) setOpened({ kind: 'link', place: isTyped ? { from: place.to - 2, to: place.to, attributes: {}, isLink: false, isTyped } : place })
    },
    openCode: (position) => setOpened({ kind: 'code', position }),
    openDialog: setOpened,
    toggleCode() {
      const { current: made } = editorRef
      if (!made) return
      if (isCode.current) return closeCode.current()
      // The code takes the place of the whole text, and a file would get lost with that.
      endUploads()
      setCode(texts.write(made.state.doc))
      say(words.saidCodeShown, true)
    },
    togglePanel(next) {
      const isOpen = shownPanel.current === next
      setPanel(isOpen ? null : next)
      if (isOpen) editorRef.current?.view.focus()
    },
    leaveText: () => page.current?.focus(),
    goToPart(isBack) {
      const parts = [...(root.current?.querySelectorAll<HTMLElement>('[data-part]') ?? [])].filter((part) => !part.closest('[hidden]'))
      const at = parts.findIndex((part) => part.contains(document.activeElement))
      parts[(at + (isBack ? parts.length - 1 : 1)) % parts.length]?.focus()
    },
  }), [texts, words, host, presets, readOnly, dir, say, endUploads])
  const now = useLatest(shell)
  isCode.current = code !== null
  shownPanel.current = panel

  const extensions = useMemo(() => [
    ...documentExtensions(blocks, blockViews(() => now.current)),
    undoHistory,
    lockKeeper(() => now.current.say(now.current.words.saidLocked, true)),
    Extension.create({
      name: 'dropping',
      addProseMirrorPlugins: () => [dropCursor({ color: false, class: 'blocks-drop' })],
      onBeforeCreate() { uploads.current = new AbortController() },
      onDestroy() { uploads.current.abort() },
    }),
    hints(() => now.current),
    besideLine(texts),
    clipboard(texts, {
      isUsable: (block) => isUsable(block, now.current.host),
      host: () => now.current.host,
      signal: () => uploads.current.signal,
      onAddress: (node) => now.current.say(now.current.words.saidAdded(titleOfAll([node], texts, now.current.words))),
      upload: (file, signal) => {
        const { uploadFile } = now.current.host
        return uploadFile ? uploadFile(file, { signal }) : Promise.reject(new Error('The app takes no files'))
      },
      onUpload(state, nodes) {
        const { words: current } = now.current
        now.current.say(state === 'added' ? current.saidAdded(titleOfAll(nodes, texts, current)) : state === 'started' ? current.saidUploading : current.saidUploadFailed)
      },
      onStuck: (selection) => actions.sayWhyStuck(now.current, selection),
      onCopy(nodes, isCut) {
        const { words: current } = now.current
        now.current.say((isCut ? current.saidCut : current.saidCopied)(titleOfAll(nodes, texts, current)))
      },
    }),
    blockKeys(() => now.current),
    ...blocks.flatMap((block) => block.extensions ?? []),
    slashList(texts, (key) => slash.current?.key(key) ?? false),
  ], [blocks, texts, now])

  // The hint is not there when the text is only read.
  const about = [describedBy, readOnly ? '' : hintId].filter(Boolean).join(' ')
  const editorProps = useMemo(() => {
    const attributes: Record<string, string> = { role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, class: 'blocks-text' }
    if (about) attributes['aria-describedby'] = about
    return { attributes }
  }, [label, about])
  const editor = useEditor({
    extensions,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editable: !readOnly,
    editorProps,
    onBeforeCreate({ editor: made }) {
      // Tiptap takes a finished document, too, but its type does not say so.
      made.options.content = texts.read(saved.current, made.schema) as unknown as Content
    },
    onUpdate({ editor: changed }) {
      const next = texts.write(changed.state.doc)
      if (next !== saved.current) send(next)
    },
  })
  useEffect(() => { editorRef.current = editor }, [editor])
  useEffect(() => {
    editor?.setEditable(!readOnly, false)
    if (readOnly) endUploads()
  }, [editor, readOnly, endUploads])

  // The app can put another text in, with an undo of its own. What the editor said itself comes back here, too, and is no news.
  useEffect(() => {
    if (value === saved.current) {
      sent.current = []
      return
    }
    const replace = () => {
      saved.current = value
      sent.current = []
      giveIn.current = null
      // Nothing that was started in the old text may end in this one.
      endUploads()
      setOpened(null)
      setCode((open) => (open === null ? null : value))
      if (!editor) return
      const { view, state } = editor
      view.updateState(EditorState.create({ doc: texts.read(value, state.schema), plugins: state.plugins }))
      editor.emit('transaction', { editor, transaction: editor.state.tr, appendedTransactions: [] })
    }
    const index = sent.current.indexOf(value)
    if (index < 0) return replace()
    // It can be late, and a newer one is on its way. When none comes, the app wants this one.
    sent.current = sent.current.slice(index)
    giveIn.current = () => { if (value !== saved.current) replace() }
    waitForEcho()
    return () => {
      giveIn.current = null
      clearTimeout(echoTimer.current)
    }
  }, [value, editor, texts, waitForEcho, endUploads])

  useEffect(() => {
    if (!editor || !opened) return
    const follow = ({ transaction }: { transaction: Transaction }) => { if (transaction.docChanged) setOpened((now) => moved(now, transaction)) }
    editor.on('transaction', follow)
    return () => { editor.off('transaction', follow) }
  }, [editor, opened])

  closeCode.current = () => {
    if (!editor || code === null) return
    setCode(null)
    if (code !== texts.write(editor.state.doc)) {
      step(editor, (tr) => freely(tr).replaceWith(0, tr.doc.content.size, texts.read(code, editor.schema).content))
    }
    say(words.saidTextShown, true)
    // It is hidden until the next render.
    setTimeout(() => focusText(editor))
  }
  // A key in a window that belongs to the editor is not about the text.
  const press = (event: KeyboardEvent<HTMLDivElement>) => {
    const { target, currentTarget, nativeEvent } = event
    if (!editor || readOnly || event.defaultPrevented || !(target instanceof HTMLElement) || !currentTarget.contains(target)) return
    const isInText = editor.view.dom.contains(target) || target.matches('input, textarea, select')
    const isUndone = code === null && target.matches('input, textarea') && target.closest('[data-saves-letters]') !== null && fieldKeyHandler(editor, shell)(nativeEvent)
    if (!isUndone && !editorKeyHandler(editor, shell)(nativeEvent) && (isInText || code !== null || !blockKeyHandler(editor, shell)(nativeEvent))) return
    event.preventDefault()
    event.stopPropagation()
    // The field can be gone with its block, and the focus must not go with it.
    if (isUndone) setTimeout(() => { if (!target.isConnected) focusText(editor) })
  }
  if (!editor) return <div className="blocks-page" aria-busy="true" />
  const windowProps = { editor, onClose: () => setOpened(null) }
  return (
    <ShellProvider value={shell}>
      <div ref={root} className="blocks-parts" onKeyDown={press}>
        {code === null ? null : (
          <CodeView
            code={code}
            label={label}
            onChange={(next) => {
              setCode(next)
              send(next)
            }}
            onClose={() => closeCode.current()}
          />
        )}
        <div hidden={code !== null}>
          <Workspace
            editor={editor}
            label={label}
            bar={bar}
            slash={slash}
            page={page}
            panel={panel}
            isWriting={isWriting}
            onHighlight={() => setOpened({ kind: 'highlight' })}
          />
        </div>
      </div>
      {readOnly ? null : <p id={hintId} className="blocks-hint">{words.keysHint}</p>}
      <p role="status" className="blocks-hidden">{said}</p>
      <p aria-live="assertive" className="blocks-hidden">{urgent}</p>
      {opened?.kind === 'link' ? <LinkDialog {...windowProps} place={opened.place} /> : null}
      {opened?.kind === 'highlight' ? <HighlightDialog {...windowProps} /> : null}
      {opened?.kind === 'code' ? <CodeDialog {...windowProps} position={opened.position} /> : null}
      {opened?.kind === 'lock' ? <LockDialog {...windowProps} position={opened.position} /> : null}
      {opened?.kind === 'rename' ? <RenameDialog {...windowProps} position={opened.position} /> : null}
      {opened?.kind === 'hide' ? <HideDialog {...windowProps} position={opened.position} /> : null}
      {opened?.kind === 'compare' ? <CompareDialog {...windowProps} position={opened.position} /> : null}
      {opened?.kind === 'pattern' ? <PatternDialog {...windowProps} /> : null}
      {opened?.kind === 'shortcuts' ? <ShortcutsDialog {...windowProps} /> : null}
    </ShellProvider>
  )
}

/** The whole text as it is saved. */
function CodeView({ code, label, onChange, onClose }: { code: string; label: string; onChange(code: string): void; onClose(): void }) {
  const { words, readOnly } = useShell()
  return (
    <div className="blocks-code-view">
      <div className="blocks-top" data-part="" tabIndex={-1}><ToolButton label={words.visual} icon={CloseIcon} aria-keyshortcuts={ariaKeys('code')} onClick={onClose} /></div>
      <Textarea data-part="" autoFocus aria-label={`${label}: ${words.code}`} className="blocks-code" dir="ltr" rows={24} spellCheck={false} readOnly={readOnly} value={code} onValueChange={onChange} />
    </div>
  )
}

interface WorkspaceProps {
  readonly editor: Editor
  readonly label: string
  readonly bar: Ref<BlockBarHandle>
  readonly slash: Ref<SlashListHandle>
  readonly page: RefObject<HTMLDivElement | null>
  readonly panel: Panel | null
  readonly isWriting: boolean
  onHighlight(): void
}

function Workspace({ editor, label, bar, slash, page, panel, isWriting, onHighlight }: WorkspaceProps) {
  const shell = useShell()
  const { words, readOnly, setWriting, say, togglePanel } = shell
  const state = useEditorNow(editor)
  const asked = askedBlock(state)
  /** The place for the first block from the list, when somebody asked for one. */
  const [adding, setAdding] = useState<{ readonly at: number | null } | null>(null)
  // The tools at the block are there from the first time somebody works in the text.
  const [isUsed, setUsed] = useState(false)
  const toText = () => focusText(editor)
  // A finger only touches, and never moves over the text.
  const showTools = () => { if (isWriting) setWriting(false) }
  const stop = useOneTabStop(toText)
  const closeAdding = useCallback(() => setAdding(null), [])
  const toggleAdding = () => {
    setAdding(adding ? null : { at: null })
    if (adding) toText()
  }
  // Letters marked over several blocks have no command of ours that could say it.
  const marked = isAcross(state.selection) ? countOfShown(state.selection) : 0
  useEffect(() => { if (marked > 1) say(words.saidSelected(words.severalBlocks(marked)), true) }, [marked, say, words])
  const go = (run: (editor: Editor) => boolean, message: string) => {
    if (run(editor)) say(message)
    // The button can be off now, and would take the focus with it.
    toText()
  }

  return (
    <>
      {readOnly ? null : (
        <div {...stop} role="toolbar" aria-label={words.tools(label)} className="blocks-top" data-part="" tabIndex={-1}>
          <ToolGroup>
            <ToolButton label={words.addBlock} icon={AddIcon} aria-expanded={adding !== null} aria-haspopup="dialog" onClick={toggleAdding} />
            <ToolButton label={words.undo} icon={UndoIcon} aria-keyshortcuts={ariaKeys('undo')} disabled={undoDepth(state) === 0} onClick={() => go(undoLast, words.saidUndone)} />
            <ToolButton label={words.redo} icon={RedoIcon} aria-keyshortcuts={ariaKeys('redo')} disabled={redoDepth(state) === 0} onClick={() => go(redoLast, words.saidRedone)} />
          </ToolGroup>
          <ToolGroup>
            <ToolButton label={words.overview} icon={OverviewIcon} aria-expanded={panel === 'overview'} aria-keyshortcuts={ariaKeys('overview')} onClick={() => togglePanel('overview')} />
            <ToolButton label={words.codeOfText} icon={CodeIcon} aria-keyshortcuts={ariaKeys('code')} onClick={shell.toggleCode} />
            <ToolButton label={words.settings} icon={SettingsIcon} aria-expanded={panel === 'settings'} aria-keyshortcuts={ariaKeys('settings')} onClick={() => togglePanel('settings')} />
            <ToolButton label={words.shortcuts} icon={KeysIcon} aria-haspopup="dialog" aria-keyshortcuts={ariaKeys('shortcuts')} onClick={() => shell.openDialog({ kind: 'shortcuts' })} />
          </ToolGroup>
        </div>
      )}
      <div className="blocks-desk">
        {adding ? <AddList editor={editor} at={adding.at} onClose={closeAdding} /> : null}
        <div
          ref={page}
          className="blocks-page"
          {...(readOnly ? {} : { 'data-part': '', tabIndex: -1, role: 'group', 'aria-label': words.frame(label) })}
          onFocus={() => setUsed(true)}
          onPointerMove={showTools}
          onPointerDown={showTools}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== 'Escape')) return
            event.preventDefault()
            event.stopPropagation()
            toText()
          }}
        >
          {/* Before the text, so that Shift + Tab leads there from the text. */}
          {readOnly || !isUsed || asked ? null : isWriting
            ? <button type="button" className="blocks-hidden" onFocus={shell.focusTools}>{words.toTools}</button>
            : <BlockBar editor={editor} handle={bar} onHighlight={onHighlight} />}
          <EditorContent editor={editor} />
          {readOnly ? null : (
            <>
              <LineHandle editor={editor} />
              <GapAdder editor={editor} onAll={(at) => setAdding({ at })} />
              {asked ? <SlashList editor={editor} asked={asked} handle={slash} /> : null}
              <button
                type="button"
                className="blocks-add-last"
                onClick={() => {
                  actions.addAtEnd(editor, shell)
                  toText()
                }}
              >
                <AddIcon />
                {words.addBlock}
              </button>
            </>
          )}
        </div>
        {panel && !readOnly ? (
          <aside className="blocks-panel" data-part="" tabIndex={-1} aria-label={panel === 'overview' ? words.overview : words.settings}>
            <div className="blocks-panel-top">
              <p>{panel === 'overview' ? words.overview : words.settings}</p>
              <ToolButton label={words.close} icon={CloseIcon} onClick={() => togglePanel(panel)} />
            </div>
            {panel === 'overview' ? <Overview editor={editor} /> : <SettingsPanel editor={editor} />}
          </aside>
        ) : null}
      </div>
    </>
  )
}
