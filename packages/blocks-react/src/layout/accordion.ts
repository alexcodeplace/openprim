import type { Attributes, Json } from '@openprim/blocks'
import type { Transaction } from '@tiptap/pm/state'
import { childrenNodeName, fieldNodeName } from '../document/names'
import { selectBlocks } from '../editing/block-selection'
import { changeValues } from '../editing/commands'
import { ACCORDION, around, boxOf, HEADING, inside, ITEM, lineIn, PANEL, valuesIn, writeIn, type Found } from './nodes'

/** What an accordion and all its titles say together. The accordion calls the level `headingLevel`. */
export type TitleLook = { readonly level?: number; readonly showIcon?: boolean | undefined; readonly iconPosition?: string | undefined }

const headingsOf = (accordion: Found): Found[] => (
  inside(accordion).filter(({ node }) => node.type.name === ITEM).flatMap(inside).filter(({ node }) => node.type.name === HEADING)
)

/** Changes how the titles look, in the accordion and in every title. */
export function changeTitles(tr: Transaction, start: number, look: TitleLook): boolean {
  const node = tr.doc.nodeAt(start)
  if (node?.type.name !== ACCORDION) return false
  const { level, ...others } = look
  const onAccordion: Record<string, Json | undefined> = { ...others, ...(level !== undefined && { headingLevel: level === 3 ? undefined : level }) }
  // Only values change, so every place stays where it is.
  for (const heading of headingsOf({ node, start })) changeValues(tr, heading.start, look)
  changeValues(tr, start, onAccordion)
  return tr.docChanged
}

/** How the title of a new entry looks: as the one of the entry beside it, or as the accordion says. */
function lookOf(accordion: Found | null, beside: Found | null): Attributes {
  const heading = beside ? inside(beside).find(({ node }) => node.type.name === HEADING) : undefined
  const { headingLevel, showIcon, iconPosition }: Attributes = accordion ? valuesIn(accordion.node) : {}
  const own: Readonly<Record<string, Json | undefined>> = heading ? valuesIn(heading.node) : { level: headingLevel ?? 3, showIcon, iconPosition }
  return Object.fromEntries(['level', 'showIcon', 'iconPosition'].flatMap((name): [string, Json][] => (own[name] === undefined ? [] : [[name, own[name]]])))
}

/** Gives a new entry without words the look of the titles around it. */
export function lookAround(tr: Transaction, item: Found, accordion: Found, beside: Found | null): void {
  const heading = inside(item).find(({ node }) => node.type.name === HEADING)
  if (heading && item.node.textContent === '' && Object.keys(valuesIn(heading.node)).length === 0) changeValues(tr, heading.start, lookOf(accordion, beside))
}

/** Adds an entry with an empty title: beside the entry that is chosen, or at the end. */
export function addItem(tr: Transaction): boolean {
  const { schema } = tr.doc.type
  const [accordion, item] = [around(tr.selection.$from, ACCORDION), around(tr.selection.$from, ITEM)]
  if (!accordion && !item) return false
  const isBeside = item !== null && (!accordion || item.start > accordion.start)
  const values = lookOf(accordion, isBeside ? item : null)

  const [heading, title] = [schema.nodes[HEADING], schema.nodes[fieldNodeName('core/accordion-heading', 'title')]]
  const line = lineIn(schema.nodes[childrenNodeName('core/accordion-panel')]!)
  const panel = boxOf(schema, 'core/accordion-panel', {}, line ? [line] : [])
  const made = heading && title && panel && boxOf(schema, 'core/accordion-item', {}, [heading.create({ values, origin: null }, title.create()), panel])
  if (!made) return false
  const place = isBeside ? item.start + item.node.nodeSize : accordion!.start + accordion!.node.nodeSize - 2
  tr.insert(place, made)
  writeIn(tr, place)
  return true
}

/** Enter in a title goes on in the text below it. */
export function goToPanel(tr: Transaction): boolean {
  const { $from } = tr.selection
  if (!$from.parent.inlineContent || $from.depth < 2 || $from.node(-1).type.name !== HEADING) return false
  const after = $from.after(-1)
  if (tr.doc.nodeAt(after)?.type.name !== PANEL) return false
  writeIn(tr, after)
  return true
}

/** The first block in columns, an accordion or tabs. */
export function selectFirst(tr: Transaction, box: Found): boolean {
  const [first] = inside(box)
  if (!first) return false
  selectBlocks(tr, first.start, first.start + first.node.nodeSize)
  return true
}
