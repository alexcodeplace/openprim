import type { BlockType } from '@openprim/blocks'
import type { Editor } from '@tiptap/core'
import type { Node as DocumentNode, ResolvedPos } from '@tiptap/pm/model'
import { useEffect, useState, type ComponentType } from 'react'
import { nodeName } from '../document/names'
import { chosenBlocks } from '../editing/block-selection'
import { hasAncestor, takes } from '../editing/commands'
import type { BlockEditorHost, EditorBlock, HostPattern } from '../types'
import { nodesOfChoice } from './actions'
import { PatternIcon } from './icons'
import type { Shell } from './shell'

/** One line in the list of blocks. */
export interface Choice {
  readonly key: string
  readonly title: string
  readonly hint: string
  readonly words: string
  readonly group: string
  readonly icon: ComponentType
  make(): readonly DocumentNode[]
}

/** Whether the app answers what a block has to ask. */
export const isUsable = ({ needs = [] }: EditorBlock, host: BlockEditorHost): boolean => needs.every((need) => host[need] !== undefined)

/** Behind the selected block, or a place between two blocks. */
const placeAt = ({ state: { doc, selection } }: Editor, at: number | null): ResolvedPos => doc.resolve(at ?? chosenBlocks(selection).end)

/** What stands around that place, the outermost first. */
function holdersAt(editor: Editor, at: number | null): readonly DocumentNode[] {
  const $at = placeAt(editor, at)
  return Array.from({ length: $at.depth + 1 }, (_, depth) => $at.node(depth))
}

const isOfferedHere = (editor: Editor, { isOffered = true }: EditorBlock, at: number | null): boolean =>
  (typeof isOffered === 'function' ? isOffered(placeAt(editor, at)) : isOffered)

/** Which blocks are in the list depends only on this. */
export const placeKey = (editor: Editor, { texts }: Shell, at: number | null): string => [
  ...holdersAt(editor, at).map((holder) => holder.type.name),
  ...texts.blocks.filter((block) => typeof block.isOffered === 'function' && isOfferedHere(editor, block, at)).map(({ type }) => type.name),
].join(' ')

/** Whether the place, or something around it, takes this block. */
function fitsHere(editor: Editor, block: BlockType, at: number | null): boolean {
  const type = editor.schema.nodes[nodeName(block.name)]!
  const holders = holdersAt(editor, at)
  if (!hasAncestor(block, holders)) return false
  // Between two blocks it has to fit right there.
  return (at === null ? holders : holders.slice(-1)).some((holder) => takes(holder, type))
}

/** The content that puts a pattern into a text: a copy, or only its number. */
const contentOf = ({ id, isSynced, content }: HostPattern): string => (isSynced && id !== undefined ? `<!-- wp:block {"ref":${id}} /-->` : content)

/** What was used last, as long as the page is open. */
let recent: readonly string[] = []
export const remember = ({ key }: Choice): void => { recent = [key, ...recent.filter((one) => one !== key)].slice(0, 9) }

/** A few to begin with: what was used last, and then the first ones of the list. */
export function firstChoices(choices: readonly Choice[], count: number): readonly Choice[] {
  const used = recent.flatMap((key) => choices.find((choice) => choice.key === key) ?? [])
  return [...used, ...choices.filter((choice) => !used.includes(choice))].slice(0, count)
}

export function choicesHere(editor: Editor, shell: Shell, patterns: readonly HostPattern[], at: number | null = null): Choice[] {
  const { texts, words, host } = shell
  const { schema } = editor.state
  return [
    ...texts.blocks.filter((block) => isOfferedHere(editor, block, at) && isUsable(block, host) && fitsHere(editor, block.type, at)).flatMap(({ type, choices }) => choices.map((choice) => ({
      key: `${type.name} ${choice.key}`,
      title: choice.title,
      hint: choice.hint,
      words: `${choice.words ?? ''} ${type.name.replace(/^core\//, '')}`,
      group: words.groups[type.group],
      icon: choice.icon,
      make: () => nodesOfChoice(editor, shell, type.name, choice),
    }))),
    ...patterns.map((pattern) => ({
      key: `pattern ${pattern.key}`, title: pattern.title, hint: '', words: '', group: words.patterns, icon: PatternIcon, make: () => texts.nodesOf(contentOf(pattern), schema),
    })),
  ]
}

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** The lines that have every word somebody typed. The ones whose title starts with it come first. */
export function findChoices(choices: readonly Choice[], typed: string): readonly Choice[] {
  const asked = plain(typed).split(/\s+/).filter(Boolean)
  if (asked.length === 0) return choices
  const rank = ({ title }: Choice) => (plain(title).startsWith(asked[0]!) ? 0 : plain(title).includes(asked[0]!) ? 1 : 2)
  return choices
    .filter(({ title, words, hint }) => asked.every((word) => plain(`${title} ${words} ${hint}`).includes(word)))
    .sort((left, right) => rank(left) - rank(right))
}

/** Patterns of the app. Without an answer the list has only blocks. */
export function usePatterns({ patterns }: BlockEditorHost): readonly HostPattern[] {
  const [found, setFound] = useState<readonly HostPattern[]>([])
  useEffect(() => {
    let isOpen = true
    patterns?.().then((all) => { if (isOpen) setFound(all) }, () => undefined)
    return () => { isOpen = false }
  }, [patterns])
  return found
}
