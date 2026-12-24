import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator } from '@openprim/ui-primitives'
import type { Editor } from '@tiptap/core'
import { useImperativeHandle, useLayoutEffect, useMemo, useState, type Ref } from 'react'
import type { Attributes, BlockType } from '@openprim/blocks'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import type { BlockDocument } from '../document/block-document'
import { same } from '../document/same'
import { chosenBlocks, hasWholeBlocks } from '../editing/block-selection'
import { freshLine, GROUP, hasFixed, isLoose, moveBlocks, turnChoices } from '../editing/commands'
import { focusText } from '../editing/focus'
import { chosenLock } from '../editing/locks'
import { openClosed } from '../editing/loose'
import { styleOf, withStyle } from '../supports/styles'
import { textAt } from '../supports/values'
import { AlignTools } from '../supports/AlignTools'
import { ToolButton, ToolGroup, ToolMenu } from '../parts/tools'
import { useOneTabStop } from '../parts/one-tab-stop'
import * as actions from './actions'
import { ariaKeys, type KeyAct } from './key-names'
import { choiceOf, SYNCED, titleOf, titleOfAll } from './titles'
import { FormatTools } from './FormatTools'
import { AroundIcon, ClosedIcon, DownIcon, MoreIcon, PatternIcon, UpIcon } from './icons'
import { placeOf } from './place'
import { useEditorNow, useShell } from './shell'

export interface BlockBarHandle {
  focus(): void
}

/** The alignments that all of these blocks have, as one type, and the values in which they agree. */
function sharedAlignment(nodes: readonly DocumentNode[], texts: BlockDocument): { readonly type: BlockType; readonly values: Attributes } | null {
  const types = nodes.map((node) => texts.of(node)?.type)
  const [first] = types
  if (!first || types.some((type) => !type)) return null
  const all = types as BlockType[]
  const supports = (['align', 'textAlign'] as const).filter((support) => all.every((type) => type.supports.includes(support)))
  const alignments = (['left', 'center', 'right', 'wide', 'full'] as const).filter((place) => all.every((type) => !type.alignments || type.alignments.includes(place)))
  const [found, ...others] = nodes.map((node) => {
    const values = texts.valuesOf(node)
    return { align: textAt(values, 'align'), style: { typography: { textAlign: textAt(values, 'textAlign') || textAt(values, 'style', 'typography', 'textAlign') } } }
  })
  return { type: { ...first, supports, alignments }, values: others.every((other) => same(other, found!)) ? found! : {} }
}

/** The tools at the block that somebody works on. */
export function BlockBar({ editor, onHighlight, handle }: { editor: Editor; onHighlight(): void; handle: Ref<BlockBarHandle> }) {
  const shell = useShell()
  const { texts, words, host } = shell
  const state = useEditorNow(editor)
  const { parent, depth, from, to, start, nodes } = chosenBlocks(state.selection)
  // It tries every one, which is too much for a render.
  const turns = useMemo(() => turnChoices(state.tr, texts), [parent, from, to, texts])
  const canOpen = useMemo(() => openClosed(state.tr, texts), [parent, from, to, texts])
  const [up, down] = useMemo(() => (['up', 'down'] as const).map((direction) => moveBlocks(state.tr, texts, direction).kind), [state.doc, depth, from, to, texts])
  const canAdd = useMemo(() => freshLine(texts, state.tr, parent) !== null, [parent, texts])
  const toText = () => focusText(editor)
  const stop = useOneTabStop(toText)
  const { ref: bar } = stop
  const [place, setPlace] = useState<{ top: number; start: number } | null>(null)
  useImperativeHandle(handle, () => ({ focus: () => bar.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus() }))

  useLayoutEffect(() => {
    const root = bar.current?.parentElement
    if (!root) return
    const put = () => {
      const at = placeOf(editor, start, root)
      if (!at || !bar.current) return
      // A block near the end of a line must not push the tools off the page.
      const next = { top: at.top, start: Math.max(0, Math.min(at.start, root.clientWidth - bar.current.offsetWidth)) }
      setPlace((now) => (now?.top === next.top && now.start === next.start ? now : next))
    }
    put()
    // Pictures load and fonts change after this.
    const watch = new ResizeObserver(put)
    watch.observe(editor.view.dom)
    return () => watch.disconnect()
  }, [editor, bar, start, state])

  const [first] = nodes
  if (!first) return null
  const single = nodes.length === 1 ? first : null
  const known = single ? texts.of(single) : undefined
  const values = single ? texts.valuesOf(single) : {}
  const title = titleOfAll(nodes, texts, words)
  const Icon = known && single ? choiceOf(known, values).icon : single ? ClosedIcon : PatternIcon
  const around = depth > 0 ? state.selection.$from.node(depth - 1) : null
  const canGroup = texts.find(GROUP) !== undefined && !nodes.some(isLoose)
  const setValues = (change: Parameters<typeof actions.setValues>[2]) => actions.setValues(editor, start, change)
  const lock = chosenLock(state.selection)
  const isFixed = hasFixed(texts, nodes)
  const shared = single ? null : sharedAlignment(nodes, texts)
  const item = (label: string, act: () => void, keys?: KeyAct, isOff = false) => (
    <DropdownMenuItem onSelect={act} disabled={isOff} aria-keyshortcuts={keys && ariaKeys(keys)}>{label}</DropdownMenuItem>
  )
  // A button that does nothing now can still be reached, and says why.
  const mover = (label: string, icon: typeof UpIcon, keys: KeyAct, kind: string | undefined, edge: string, direction: 'up' | 'down') => {
    const why = kind === 'locked' ? words.isLocked : kind === 'fixed' ? words.isPart : kind === 'stuck' ? edge : null
    return (
      <ToolButton
        label={label}
        icon={icon}
        aria-keyshortcuts={ariaKeys(keys)}
        {...(why ? { 'aria-disabled': true, title: `${label}: ${why}` } : {})}
        onClick={() => actions.move(editor, shell, direction)}
      />
    )
  }

  return (
    <div
      {...stop}
      role="toolbar"
      aria-label={words.blockTools(title)}
      className="blocks-bar"
      style={place ? { insetBlockStart: place.top, insetInlineStart: place.start } : { visibility: 'hidden' }}
    >
      <ToolGroup>
        {around ? <ToolButton label={words.selectAround(titleOf(around, texts, words))} icon={AroundIcon} onClick={() => actions.selectAt(editor, shell, state.selection.$from.before(depth - 1))} /> : null}
        <ToolMenu label={words.turnInto(title)} icon={Icon} disabled={lock.remove || (turns.length === 0 && !canOpen)} afterwards={toText}>
          {canOpen ? item(words.blocks, () => actions.openUp(editor, shell)) : null}
          {turns.map((name) => <DropdownMenuItem key={name} onSelect={() => actions.turn(editor, shell, name)}>{texts.find(name)!.choices[0].title}</DropdownMenuItem>)}
        </ToolMenu>
        {mover(words.moveUp, UpIcon, 'moveUp', up, words.isFirst, 'up')}
        {mover(words.moveDown, DownIcon, 'moveDown', down, words.isLast, 'down')}
      </ToolGroup>
      {!single && canGroup && !lock.move ? (
        <ToolGroup>
          {texts.find(GROUP)!.choices.map(({ key, title: name, icon, values: kind }) => (
            <ToolButton key={key} label={name} icon={icon} onClick={() => actions.group(editor, shell, kind ?? {})} />
          ))}
        </ToolGroup>
      ) : null}
      {shared ? <ToolGroup><AlignTools {...shared} setValues={(changes) => actions.alignAll(editor, shell, changes)} afterwards={toText} /></ToolGroup> : null}
      {known ? (
        <ToolGroup>
          <AlignTools type={known.type} values={values} setValues={setValues} afterwards={toText} />
          {known.Toolbar ? <known.Toolbar values={values} setValues={setValues} host={host} readOnly={false} editor={editor} /> : null}
        </ToolGroup>
      ) : null}
      {hasWholeBlocks(state.selection) ? null : <FormatTools editor={editor} onHighlight={onHighlight} />}
      <ToolGroup>
        <ToolMenu label={words.moreActions} icon={MoreIcon} afterwards={toText}>
          {item(words.copy, () => actions.copy(editor, shell), 'copy')}
          {item(words.cut, () => actions.copy(editor, shell, true), 'cut', lock.remove || isFixed)}
          {item(words.repeat, () => actions.repeat(editor, shell), 'repeat', lock.insert || isFixed)}
          {item(words.copyStyles, () => actions.copyStyles(editor, shell))}
          {item(words.pasteStyles, () => actions.pasteStyles(editor, shell), 'pasteStyles')}
          {known?.styles ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="blocks-menu-label">{words.look}</DropdownMenuLabel>
              <DropdownMenuRadioGroup aria-label={words.look} value={styleOf(values)} onValueChange={(name) => setValues(withStyle(values, name))}>
                {[{ name: '', title: words.standard }, ...known.styles].map(({ name, title: look }) => <DropdownMenuRadioItem key={name} value={name}>{look}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </>
          ) : null}
          <DropdownMenuSeparator />
          {item(words.addBefore, () => actions.add(editor, shell, 'before'), 'addBefore', lock.insert || !canAdd)}
          {item(words.addAfter, () => actions.add(editor, shell, 'after'), 'addAfter', lock.insert || !canAdd)}
          <DropdownMenuSeparator />
          {canGroup ? item(words.group, () => actions.group(editor, shell), 'group', lock.move || isFixed) : null}
          {known?.type.children === 'any' ? item(words.ungroup, () => actions.ungroup(editor, shell), undefined, lock.remove || isFixed) : null}
          {known ? item(words.lock, () => shell.openDialog({ kind: 'lock', position: start })) : null}
          {known ? item(words.rename, () => shell.openDialog({ kind: 'rename', position: start }), 'rename') : null}
          {known ? item(words.hide, () => shell.openDialog({ kind: 'hide', position: start }), 'hide') : null}
          {host.savePattern ? item(words.createPattern, () => shell.openDialog({ kind: 'pattern' }), undefined, isFixed) : null}
          {single && host.patterns && texts.nameOf(single) === SYNCED ? item(words.detachPattern, () => void actions.detach(editor, shell), undefined, lock.remove) : null}
          {single ? item(words.editCode, () => shell.openCode(start)) : null}
          <DropdownMenuSeparator />
          {item(words.remove, () => actions.remove(editor, shell), 'remove', lock.remove || isFixed)}
        </ToolMenu>
      </ToolGroup>
    </div>
  )
}
