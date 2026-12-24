import type { Attributes, Json, Support } from '@openprim/blocks'
import { Extension } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as DocumentNode, ResolvedPos, Schema } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { selectBlocks } from '../editing/block-selection'
import { changeValues, withChildren } from '../editing/commands'
import { lockAt } from '../editing/locks'
import { childrenNodeName } from '../document/names'
import { around, boxOf, inside, lineIn, TAB_LIST, TAB_PANEL, TAB_PANELS, TABS, valuesIn, writeIn, type Found } from './nodes'

/* The names of the tabs stand in one block, and their contents in another. They belong together by their order. */

export interface TabParts extends Found {
  readonly list: Found | null
  readonly holder: Found | null
  readonly panels: readonly Found[]
}

function partsOf(tabs: Found): TabParts {
  const parts = inside(tabs)
  const holder = parts.find(({ node }) => node.type.name === TAB_PANELS) ?? null
  return {
    ...tabs,
    list: parts.find(({ node }) => node.type.name === TAB_LIST) ?? null,
    holder,
    panels: holder ? inside(holder).filter(({ node }) => node.type.name === TAB_PANEL) : [],
  }
}

export function tabsAround($at: ResolvedPos): TabParts | null {
  const tabs = around($at, TABS)
  return tabs && partsOf(tabs)
}

/** The settings of the list that every tab shows for itself. */
export const ON_TABS: readonly Support[] = ['color', 'border']

const labelIn = (tab: Json | undefined): string => {
  const label = typeof tab === 'object' && tab !== null && !Array.isArray(tab) ? (tab as Attributes).label : undefined
  return typeof label === 'string' ? label : ''
}

/** The names as HTML. */
export const labelsOf = ({ tabs }: Attributes): string[] => (Array.isArray(tabs) ? (tabs as readonly Json[]).map(labelIn) : [])

const asTabs = (labels: readonly string[]): Json => labels.map((label) => ({ label }))

const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')

/** The words of a name. */
export function wordsOf(label: string): string {
  if (!/[<&]/.test(label)) return label
  // Never part of the page, so nothing in it loads or runs.
  const template = document.createElement('template')
  template.innerHTML = label
  return template.content.textContent ?? ''
}

/** Gives a tab another name, as the same HTML on its button and in the marker of its panel. */
export function nameTab(tr: Transaction, list: Found, index: number, name: string): boolean {
  const labels = labelsOf(valuesIn(list.node))
  if (index >= labels.length || wordsOf(labels[index]!) === name) return false
  const panel = tabsAround(tr.doc.resolve(list.start + 1))?.panels[index]
  const label = escapeText(name)
  changeValues(tr, list.start, { tabs: asTabs(labels.map((old, at) => (at === index ? label : old))) })
  if (panel) changeValues(tr, panel.start, { label: label || undefined })
  return true
}

type Shown = ReadonlyMap<number, number>
const shownKey = new PluginKey<Shown>('shownTabs')

/** Which tab of these the editor shows. It is only about the editor, and nothing of it is saved. */
export function shownTab(state: EditorState, { start, panels }: TabParts): number {
  return Math.max(0, Math.min(shownKey.getState(state)?.get(start) ?? 0, panels.length - 1))
}

export const showTab = (tr: Transaction, start: number, index: number): Transaction => tr.setMeta(shownKey, [start, index])

/** An empty tab with a line to write in. */
function newTab(schema: Schema): DocumentNode | null {
  const line = lineIn(schema.nodes[childrenNodeName('core/tab-panel')]!)
  return boxOf(schema, 'core/tab-panel', {}, line ? [line] : [])
}

/** Adds a tab at the end and goes into it. Its name follows in `keepTogether`. */
export function addTab(tr: Transaction): boolean {
  const holder = tabsAround(tr.selection.$from)?.holder
  const panel = newTab(tr.doc.type.schema)
  if (!holder || !panel) return false
  const end = holder.start + holder.node.nodeSize - 2
  tr.insert(end, panel)
  writeIn(tr, end)
  return true
}

/** Takes the tab away that is shown. The last one stays. */
export function removeTab(tr: Transaction, state: EditorState): boolean {
  const tabs = tabsAround(tr.selection.$from)
  if (!tabs || tabs.panels.length < 2) return false
  const index = shownTab(state, tabs)
  const { start, node } = tabs.panels[index]!
  tr.delete(start, start + node.nodeSize)
  const next = tabsAround(tr.doc.resolve(tabs.start))?.panels
  const goal = next?.[Math.min(index, next.length - 1)]
  if (goal) selectBlocks(tr, goal.start, goal.start + goal.node.nodeSize)
  return true
}

/** The names for panels that were moved, added or taken away. `null` when nothing of that happened. */
function followed(before: TabParts, now: TabParts): string[] | null {
  if (!before.list || !now.list || before.list.node.attrs.values !== now.list.node.attrs.values) return null
  const labels = labelsOf(valuesIn(before.list.node))
  // Older mistakes in a text stay as they are.
  if (labels.length !== before.panels.length) return null
  const nameOf = ({ node }: Found) => labelIn(node.attrs.values as Attributes)
  const next = now.panels.map((panel, index) => {
    const own = nameOf(panel)
    const same = before.panels.findIndex(({ node }) => node === panel.node)
    if (same >= 0) return labels[same]!
    if (before.panels[index] && now.panels.length === before.panels.length && nameOf(before.panels[index]) === own) return labels[index]!
    // A panel that says no name is not another one that says none either.
    const alike = own ? before.panels.findIndex((other) => nameOf(other) === own) : -1
    // Nobody cleans what only a marker says, so just its words go onto a button.
    return alike >= 0 ? labels[alike]! : escapeText(wordsOf(own))
  })
  return next.length === labels.length && next.every((label, index) => label === labels[index]) ? null : next
}

/** The numbers in the marker still mean the same tab, or the last one when that tab is gone. */
function followNumbers(tr: Transaction, start: number, before: TabParts, now: TabParts): void {
  if (before.node.attrs.values !== now.node.attrs.values) return
  for (const name of ['activeTabIndex', 'editorActiveTabIndex']) {
    const index = valuesIn(now.node)[name]
    const panel = typeof index === 'number' ? before.panels[index]?.node : undefined
    if (!panel) continue
    const place = now.panels.findIndex(({ node }) => node === panel)
    changeValues(tr, start, { [name]: place >= 0 ? place : Math.min(index as number, now.panels.length - 1) })
  }
}

/** Puts an empty tab into tabs that have to stay when their last one is gone. */
function refill(tr: Transaction, start: number, before: TabParts, now: TabParts): void {
  const panel = newTab(tr.doc.type.schema)
  if (!before.holder || !panel) return
  const holder = withChildren(before.holder.node, [panel])
  if (now.list) changeValues(tr, tr.mapping.map(now.list.start), { tabs: asTabs(['']) })
  if (now.holder) {
    const from = tr.mapping.map(now.holder.start)
    tr.replaceWith(from, from + now.holder.node.nodeSize, holder)
  } else tr.insert(start + now.node.nodeSize - 2, holder)
}

function tabsIn(document: DocumentNode): Found[] {
  const found: Found[] = []
  document.descendants((node, start) => {
    if (node.type.name === TABS) found.push({ node, start })
    return !node.inlineContent
  })
  return found
}

/** Whatever moves, copies or deletes a panel, its name goes along. Without a panel there are no tabs, unless a lock keeps them. */
function keepTogether(transactions: readonly Transaction[], old: EditorState, now: EditorState): Transaction | null {
  if (old.doc === now.doc || transactions.some(isHistoryTransaction)) return null
  const { tr } = now
  for (const found of tabsIn(old.doc)) {
    const before = partsOf(found)
    let start: number | null = found.start
    for (const { mapping } of transactions) {
      const mapped: { pos: number; deletedAfter: boolean } | null = start === null ? null : mapping.mapResult(start, 1)
      start = mapped && !mapped.deletedAfter ? mapped.pos : null
    }
    const node = start === null ? null : now.doc.nodeAt(start)
    if (start === null || node?.type.name !== TABS || node === found.node) continue
    const parts = partsOf({ node, start })
    if (before.panels.length > 0 && parts.panels.length === 0) {
      const [from, to] = [tr.mapping.map(start), tr.mapping.map(start + node.nodeSize)]
      if (lockAt(tr.doc, from).remove) {
        refill(tr, from, before, parts)
        continue
      }
      const { parent } = tr.doc.resolve(from)
      const line = parent.childCount === 1 ? lineIn(parent.type) : null
      if (line) tr.replaceWith(from, to, line)
      else tr.delete(from, to)
      continue
    }
    const labels = followed(before, parts)
    if (labels) changeValues(tr, tr.mapping.map(parts.list!.start), { tabs: asTabs(labels) })
    followNumbers(tr, tr.mapping.map(start), before, parts)
  }
  return tr.docChanged ? tr : null
}

export const tabsTogether = Extension.create({
  name: 'tabsTogether',

  addProseMirrorPlugins: () => [new Plugin<Shown>({
    key: shownKey,
    state: {
      init: () => new Map(),
      apply(tr, before) {
        const next = new Map<number, number>()
        for (const [start, index] of before) {
          const { pos, deletedAfter } = tr.mapping.mapResult(start, 1)
          if (!deletedAfter) next.set(pos, index)
        }
        const told = tr.getMeta(shownKey) as readonly [number, number] | undefined
        if (told) next.set(...told)
        // Whoever goes into a panel has to see it.
        const { $from } = tr.selection
        for (let depth = 4; tr.selectionSet && depth <= $from.depth; depth += 1) {
          const isIn = $from.node(depth).type.name === childrenNodeName('core/tab-panels') && $from.node(depth - 3).type.name === TABS
          if (isIn) next.set($from.before(depth - 3), $from.index(depth))
        }
        return next
      },
    },
    appendTransaction: keepTogether,
    props: {
      decorations(state) {
        const hidden: Decoration[] = []
        for (const tabs of tabsIn(state.doc)) {
          const parts = partsOf(tabs)
          const shown = shownTab(state, parts)
          parts.panels.forEach(({ node, start }, index) => {
            if (index !== shown) hidden.push(Decoration.node(start, start + node.nodeSize, { hidden: '' }))
          })
        }
        return DecorationSet.create(state.doc, hidden)
      },
    },
  })],
})
