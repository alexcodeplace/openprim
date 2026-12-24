import { Button, Dialog, DialogContent, DialogTitle, Field, Input, Switch } from '@openprim/ui-primitives'
import { writeBlocks, type Attributes, type Block, type Json } from '@openprim/blocks'
import type { Editor } from '@tiptap/core'
import { useState, type ReactNode } from 'react'
import { chosenBlocks, selectBlocks } from '../editing/block-selection'
import { accepts } from '../editing/commands'
import { backToText } from '../editing/focus'
import { change } from '../editing/history'
import { lockAt } from '../editing/locks'
import { asHtml, brokenBlock, repaired } from '../editing/repair'
import { changeAt, valueAt } from '../supports/values'
import * as actions from './actions'
import { shortcutsIn } from './key-names'
import { useShell } from './shell'
import { ownName, SYNCED, titleOf } from './titles'

/* The windows that the menu of a block opens, and the list of all keys. */

interface DialogProps {
  readonly editor: Editor
  onClose(): void
}
interface BlockDialogProps extends DialogProps {
  readonly position: number
}

function EditorDialog({ editor, title, isWide, onClose, children }: DialogProps & { readonly title: string; readonly isWide?: boolean; readonly children: ReactNode }) {
  const { dir } = useShell()
  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen) onClose() }}>
      <DialogContent dir={dir} aria-describedby={undefined} className={isWide ? 'blocks-dialog blocks-dialog-wide' : 'blocks-dialog'} onCloseAutoFocus={backToText(editor)}>
        <DialogTitle>{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}

function DialogForm({ onApply, onClose, children }: { onApply(): void; onClose(): void; readonly children: ReactNode }) {
  const { words } = useShell()
  return (
    <form
      className="blocks-dialog-fields"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        // A form around the editor must not be sent with it.
        event.stopPropagation()
        onApply()
      }}
    >
      {children}
      <div className="blocks-dialog-actions">
        <Button tone="surface" onClick={onClose}>{words.cancel}</Button>
        <Button type="submit" tone="accent">{words.apply}</Button>
      </div>
    </form>
  )
}

export function LockDialog({ editor, position, onClose }: BlockDialogProps) {
  const { texts, words } = useShell()
  const node = editor.state.doc.nodeAt(position)!
  const values = texts.valuesOf(node)
  const [before] = useState(() => lockAt(editor.state.doc, position))
  const [move, setMove] = useState(before.move)
  const [remove, setRemove] = useState(before.remove)
  const [isInside, setInside] = useState(values.templateLock === 'all')
  const hasInside = texts.of(node)?.type.children !== undefined
  const apply = () => {
    const inside: Json | undefined = isInside ? 'all' : values.templateLock === 'all' ? undefined : values.templateLock
    actions.setValues(editor, position, {
      // Against a lock from around it, the block has to say that it is free.
      lock: move || remove || before.isFromAround ? { move, remove } : undefined,
      ...(hasInside ? { templateLock: inside } : {}),
    })
    onClose()
  }
  return (
    <EditorDialog editor={editor} title={`${words.lock}: ${titleOf(node, texts, words)}`} onClose={onClose}>
      <DialogForm onApply={apply} onClose={onClose}>
        <Switch label={words.lockMove} checked={move} onCheckedChange={setMove} />
        <Switch label={words.lockRemove} checked={remove} onCheckedChange={setRemove} />
        {hasInside ? <Switch label={words.lockInside} checked={isInside} onCheckedChange={setInside} /> : null}
      </DialogForm>
    </EditorDialog>
  )
}

export function RenameDialog({ editor, position, onClose }: BlockDialogProps) {
  const { texts, words, say } = useShell()
  const node = editor.state.doc.nodeAt(position)!
  const [name, setName] = useState(ownName(node, texts))
  const apply = () => {
    const next = name.trim()
    if (next !== ownName(node, texts)) {
      actions.setValues(editor, position, changeAt(texts.valuesOf(node), ['metadata', 'name'], next || undefined))
      say(next ? words.saidRenamed(next) : words.saidNameGone, true)
    }
    onClose()
  }
  return (
    <EditorDialog editor={editor} title={`${words.rename}: ${titleOf(node, texts, words)}`} onClose={onClose}>
      <DialogForm onApply={apply} onClose={onClose}>
        <Field label={words.blockName} hint={words.blockNameHint}><Input autoFocus autoComplete="off" value={name} onValueChange={setName} /></Field>
      </DialogForm>
    </EditorDialog>
  )
}

const SCREENS = ['desktop', 'tablet', 'mobile'] as const

export function HideDialog({ editor, position, onClose }: BlockDialogProps) {
  const { texts, words } = useShell()
  const node = editor.state.doc.nodeAt(position)!
  const values = texts.valuesOf(node)
  const said = valueAt(values, ['metadata', 'blockVisibility'])
  const [isEverywhere, setEverywhere] = useState(said === false)
  const [screens, setScreens] = useState<readonly string[]>(() => SCREENS.filter((screen) => valueAt(values, ['metadata', 'blockVisibility', 'viewport', screen]) === false))
  const titles = { desktop: words.hideOnDesktop, tablet: words.hideOnTablet, mobile: words.hideOnMobile }
  const apply = () => {
    const viewport: Attributes = Object.fromEntries(SCREENS.filter((screen) => screens.includes(screen)).map((screen) => [screen, false]))
    const next = isEverywhere ? false : screens.length > 0 ? { viewport } : undefined
    actions.setValues(editor, position, changeAt(values, ['metadata', 'blockVisibility'], next))
    onClose()
  }
  return (
    <EditorDialog editor={editor} title={`${words.hide}: ${titleOf(node, texts, words)}`} onClose={onClose}>
      <DialogForm onApply={apply} onClose={onClose}>
        <p className="blocks-status">{words.hideHint}</p>
        <Switch label={words.hideEverywhere} checked={isEverywhere} onCheckedChange={setEverywhere} />
        {SCREENS.map((screen) => (
          <Switch
            key={screen}
            label={titles[screen]}
            disabled={isEverywhere}
            checked={isEverywhere || screens.includes(screen)}
            onCheckedChange={(isOn) => setScreens((now) => (isOn ? [...now, screen] : now.filter((one) => one !== screen)))}
          />
        ))}
      </DialogForm>
    </EditorDialog>
  )
}

export function PatternDialog({ editor, onClose }: DialogProps) {
  const { texts, words, host, say } = useShell()
  const [title, setTitle] = useState('')
  const [categories, setCategories] = useState('')
  const [isSynced, setSynced] = useState(true)
  const [problem, setProblem] = useState<'title' | 'saving' | null>(null)
  const [isSaving, setSaving] = useState(false)
  const apply = async () => {
    const name = title.trim()
    if (!name) return setProblem('title')
    if (isSaving || !host.savePattern) return
    setSaving(true)
    setProblem(null)
    try {
      const { nodes } = chosenBlocks(editor.state.selection)
      const saved = await host.savePattern({
        title: name, content: texts.codeOf(nodes), categories: categories.split(',').map((one) => one.trim()).filter(Boolean), isSynced,
      })
      if (editor.isDestroyed) return
      const { parent, from, to, start, end, nodes: now } = chosenBlocks(editor.state.selection)
      const [only, second] = now
      // What was changed or left in the meantime stays as it is. The app has the pattern all the same.
      const isSame = now.length === nodes.length && now.every((node, index) => node === nodes[index])
      if (isSynced) {
        if (saved.id === undefined) throw new Error('A synced pattern needs an id')
        const block: Block = { name: SYNCED, attributes: { ref: saved.id }, parts: [], children: [] }
        if (isSame) change(editor, (tr) => {
          const made = texts.nodesFrom([block], editor.schema)
          if (!accepts(parent, from, to, made)) return false
          tr.replaceWith(start, end, made)
          selectBlocks(tr, start, start + tr.doc.nodeAt(start)!.nodeSize)
          return true
        })
      } else if (isSame && only && !second && texts.of(only)) {
        const metadata = valueAt(texts.valuesOf(only), ['metadata']) as Attributes | undefined
        actions.setValues(editor, start, { metadata: { ...metadata, patternName: saved.id === undefined ? saved.key : `${SYNCED}/${saved.id}`, name } })
      }
      say(words.saidPatternAdded(name))
      onClose()
    } catch {
      setProblem('saving')
      setSaving(false)
    }
  }
  return (
    <EditorDialog editor={editor} title={words.createPattern} onClose={onClose}>
      <DialogForm onApply={() => void apply()} onClose={onClose}>
        <Field label={words.patternTitle} {...(problem === 'title' ? { error: words.patternTitleMissing } : {})}><Input autoFocus autoComplete="off" value={title} onValueChange={setTitle} /></Field>
        <Field label={words.patternCategories} hint={words.patternCategoriesHint}><Input autoComplete="off" value={categories} onValueChange={setCategories} /></Field>
        <Switch label={words.patternSynced} hint={words.patternSyncedHint} checked={isSynced} onCheckedChange={setSynced} />
        <p role="status" className="blocks-status">{problem === 'saving' ? words.patternFailed : ''}</p>
      </DialogForm>
    </EditorDialog>
  )
}

export function ShortcutsDialog({ editor, onClose }: DialogProps) {
  const { words } = useShell()
  return (
    <EditorDialog editor={editor} title={words.shortcuts} onClose={onClose}>
      <dl className="blocks-shortcuts">
        {shortcutsIn(words).map(({ title, keys }, index) => (
          <div key={index}>
            <dt>{title}</dt>
            <dd>{keys.map((key) => <kbd key={key}>{key}</kbd>)}</dd>
          </div>
        ))}
      </dl>
    </EditorDialog>
  )
}

/** A block whose markup does not fit its settings, as it is and as it would be. */
export function CompareDialog({ editor, position, onClose }: BlockDialogProps) {
  const shell = useShell()
  const { texts, words } = shell
  const node = editor.state.doc.nodeAt(position)!
  const [block] = useState(() => brokenBlock(node, texts))
  if (!block) return null
  const [next, html] = [repaired(block, texts), asHtml(block, texts)]
  const put = (made: Block) => {
    actions.replaceClosed(editor, shell, position, made)
    onClose()
  }
  const versions = [{ title: words.compareNow, code: writeBlocks([block]) }, ...(next ? [{ title: words.compareRepaired, code: writeBlocks([next]) }] : [])]
  return (
    <EditorDialog editor={editor} title={words.brokenBlock(titleOf(node, texts, words))} isWide onClose={onClose}>
      <div className="blocks-dialog-fields">
        <div className="blocks-compare">
          {versions.map(({ title, code }) => (
            <figure key={title}>
              <figcaption>{title}</figcaption>
              <pre className="blocks-code" dir="ltr" tabIndex={0}>{code}</pre>
            </figure>
          ))}
        </div>
        <div className="blocks-dialog-actions">
          <Button tone="surface" onClick={onClose}>{words.cancel}</Button>
          {html ? <Button tone="surface" onClick={() => put(html)}>{words.makeHtml}</Button> : null}
          <Button
            tone="surface"
            onClick={() => {
              actions.openClosedAt(editor, shell, position)
              onClose()
            }}
          >
            {words.makeBlocks}
          </Button>
          {next ? <Button tone="accent" onClick={() => put(next)}>{words.repair}</Button> : null}
        </div>
      </div>
    </EditorDialog>
  )
}
