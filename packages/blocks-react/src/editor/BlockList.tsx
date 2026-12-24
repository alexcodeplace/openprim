import type { Editor } from '@tiptap/core'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { Input } from '@openprim/ui-primitives'
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { askedBlock, closeBlockList, type Asked } from '../editing/slash'
import * as actions from './actions'
import { choicesHere, findChoices, firstChoices, placeKey, remember, usePatterns, type Choice } from './choices'
import { CloseIcon } from './icons'
import { ToolButton } from '../parts/tools'
import { useEditorNow, useShell } from './shell'

/** `most`: how many are shown before somebody types. */
function useChoices(editor: Editor, typed: string, at: number | null = null, most?: number) {
  const shell = useShell()
  useEditorNow(editor)
  const patterns = usePatterns(shell.host)
  const place = placeKey(editor, shell, at)
  const all = useMemo(() => choicesHere(editor, shell, patterns, at), [editor, shell, patterns, place])
  const choices = useMemo(() => (typed.trim() === '' && most !== undefined ? firstChoices(all, most) : findChoices(all, typed)), [all, typed, most])
  const [active, setActive] = useState(0)
  useEffect(() => setActive(0), [typed])
  const current = Math.min(active, choices.length - 1)
  /** Up and down go round. Returns whether the key was one of them. */
  const go = (key: string): boolean => {
    if (choices.length === 0 || (key !== 'ArrowDown' && key !== 'ArrowUp')) return false
    setActive((current + (key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length)
    return true
  }
  return { choices, current, setActive, go }
}

function Lines({ id, choices, current, isGrouped, onPoint, onChoose }: {
  id: string; choices: readonly Choice[]; current: number; isGrouped: boolean; onPoint(index: number): void; onChoose(choice: Choice): void
}) {
  const { words } = useShell()
  useEffect(() => { document.getElementById(`${id}-${current}`)?.scrollIntoView?.({ block: 'nearest' }) }, [id, current])
  const line = (choice: Choice): ReactNode => {
    const index = choices.indexOf(choice)
    const Icon = choice.icon
    return (
      <button
        key={choice.key}
        type="button"
        // The arrow keys of the field that has the focus go through the list.
        tabIndex={-1}
        id={`${id}-${index}`}
        role="option"
        aria-selected={index === current}
        className="blocks-choice"
        // The cursor stays where it is, so a press must not take the focus.
        onMouseDown={(event) => event.preventDefault()}
        onPointerMove={() => onPoint(index)}
        onClick={() => onChoose(choice)}
      >
        <Icon />
        <span>{choice.title}</span>
        {choice.hint ? <span className="blocks-choice-hint">{choice.hint}</span> : null}
      </button>
    )
  }
  return (
    <>
      <div id={id} role="listbox" aria-label={words.blocks}>
        {isGrouped
          ? [...new Set(choices.map(({ group }) => group))].map((group) => (
              <div key={group} role="group" aria-label={group}>
                <p className="blocks-choice-group" aria-hidden="true">{group}</p>
                {choices.filter((choice) => choice.group === group).map(line)}
              </div>
            ))
          : choices.map(line)}
      </div>
      {choices.length === 0 ? <p className="blocks-none">{words.noBlocks}</p> : null}
    </>
  )
}

export interface SlashListHandle {
  /** Whether the list used the key. */
  key(key: string): boolean
}

const HEIGHT = 340
/** With less room than this below the line, and more above, it opens upwards. */
const LEAST = 200
/** How many blocks it shows before somebody types more than the "/". */
const FIRST = 9

/** The list that "/" opens. The cursor stays in the text, and what is typed there narrows the list. */
export function SlashList({ editor, asked, handle }: { editor: Editor; asked: Asked; handle: Ref<SlashListHandle> }) {
  const id = useId()
  const shell = useShell()
  const box = useRef<HTMLDivElement>(null)
  const { choices, current, setActive, go } = useChoices(editor, asked.words, null, FIRST)
  const [place, setPlace] = useState<{ start: number; top?: number; bottom?: number; height: number } | null>(null)

  useLayoutEffect(() => {
    const root = box.current?.parentElement
    if (!root) return
    const outer = root.getBoundingClientRect()
    const line = editor.view.coordsAtPos(asked.from)
    // On a phone the keyboard leaves only a part of the window.
    const below = (window.visualViewport?.height ?? window.innerHeight) - line.bottom - 16
    const isUp = below < LEAST && line.top - 80 > below
    const start = shell.dir === 'rtl' ? outer.right - line.right : line.left - outer.left
    setPlace({
      start: Math.max(0, Math.min(start, outer.width - box.current!.offsetWidth)),
      ...(isUp ? { bottom: outer.bottom - line.top + 8 } : { top: line.bottom - outer.top + 8 }),
      height: Math.max(LEAST, Math.min(HEIGHT, isUp ? line.top - 80 : below)),
    })
  }, [editor, asked.from, shell.dir])

  useEffect(() => {
    const { dom } = editor.view
    const names = { 'aria-autocomplete': 'list', 'aria-haspopup': 'listbox', 'aria-controls': id, 'aria-owns': id, ...(current >= 0 ? { 'aria-activedescendant': `${id}-${current}` } : {}) }
    for (const [name, value] of Object.entries(names)) dom.setAttribute(name, value)
    return () => { for (const name of Object.keys(names)) dom.removeAttribute(name) }
  }, [editor, id, current])

  const { say, words } = shell
  const count = choices.length
  useEffect(() => say(count > 0 ? `${words.results(count)} ${words.listHint}` : words.results(count)), [say, words, count])

  const choose = (choice: Choice) => {
    const now = askedBlock(editor.state)
    if (!now) return
    if (actions.insert(editor, shell, choice.make(), { asked: now })) remember(choice)
    else closeBlockList(editor)
    editor.view.focus()
  }
  useImperativeHandle(handle, () => ({
    key(key) {
      if (go(key)) return true
      const choice = choices[current]
      if (!choice) {
        closeBlockList(editor)
        return false
      }
      choose(choice)
      return true
    },
  }))

  return (
    <div
      ref={box}
      className="blocks-list blocks-float"
      onMouseDown={(event) => event.preventDefault()}
      style={place ? { insetInlineStart: place.start, insetBlockStart: place.top, insetBlockEnd: place.bottom, maxBlockSize: place.height } : { visibility: 'hidden' }}
    >
      <Lines id={id} choices={choices} current={current} isGrouped={false} onPoint={setActive} onChoose={choose} />
    </div>
  )
}

/**
 * The list that the button opens, beside the text. It stays open after a choice, so that somebody can add several. The first
 * one goes to `at`, when somebody asked for a place, and every other one below the one before.
 */
export function AddList({ editor, at, onClose }: { editor: Editor; at: number | null; onClose(): void }) {
  const id = useId()
  const shell = useShell()
  const { words } = shell
  const [typed, setTyped] = useState('')
  const [place, setPlace] = useState(at)
  const last = useRef<DocumentNode | null>(null)
  const { choices, current, setActive, go } = useChoices(editor, typed, place)
  useEffect(() => setPlace(at), [at])
  // The place is between the same two blocks after a change elsewhere.
  useEffect(() => {
    const follow = ({ transaction }: { transaction: Transaction }) => {
      if (transaction.docChanged) setPlace((now) => (now === null ? null : transaction.mapping.map(now)))
      else if (transaction.selectionSet) setPlace(null)
    }
    editor.on('transaction', follow)
    return () => { editor.off('transaction', follow) }
  }, [editor])
  const { say } = shell
  const count = choices.length
  useEffect(() => { if (typed.trim() !== '') say(words.results(count)) }, [say, words, count, typed])

  const choose = (choice: Choice) => {
    // An empty line that came from here is no place to fill.
    if (!actions.insert(editor, shell, choice.make(), { at: place, isBelow: last.current === editor.state.doc })) return
    remember(choice)
    last.current = editor.state.doc
    setPlace(null)
  }
  return (
    <div
      role="dialog"
      aria-label={words.addBlock}
      className="blocks-add-list"
      data-part=""
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onClose()
          editor.view.focus()
        } else if (go(event.key)) event.preventDefault()
        else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault()
          const choice = choices[current]
          if (choice) choose(choice)
        }
      }}
    >
      <div className="blocks-search">
        <Input
          type="search"
          role="combobox"
          autoFocus
          autoComplete="off"
          aria-label={words.searchBlocks}
          placeholder={words.searchBlocks}
          aria-expanded
          aria-controls={id}
          aria-autocomplete="list"
          aria-activedescendant={current >= 0 ? `${id}-${current}` : undefined}
          value={typed}
          onValueChange={setTyped}
        />
        <ToolButton label={words.close} icon={CloseIcon} onClick={() => { onClose(); editor.view.focus() }} />
      </div>
      <div className="blocks-list-lines">
        <Lines id={id} choices={choices} current={current} isGrouped={typed.trim() === ''} onPoint={setActive} onChoose={choose} />
      </div>
    </div>
  )
}
