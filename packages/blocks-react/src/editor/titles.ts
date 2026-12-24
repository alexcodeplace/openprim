import type { Attributes } from '@openprim/blocks'
import type { Node as DocumentNode } from '@tiptap/pm/model'
import type { BlockDocument } from '../document/block-document'
import { closedBlock } from '../document/closed'
import { same } from '../document/same'
import { textAt, valueAt } from '../supports/values'
import type { BlockEditorTexts } from '../texts'
import type { BlockChoice, EditorBlock } from '../types'

/** The variant that a block is, such as a row among the groups. */
export function choiceOf({ choices }: EditorBlock, values: Attributes): BlockChoice {
  const [first, ...variants] = choices
  return variants.find((variant) => {
    if (variant.matches) return variant.matches(values)
    const wanted = Object.entries(variant.values ?? {})
    return wanted.length > 0 && wanted.every(([name, value]) => same(values[name], value))
  }) ?? first
}

/** Stands for a pattern that the app keeps. */
export const SYNCED = 'core/block'

/** The name that somebody gave a block. */
export const ownName = (node: DocumentNode, texts: BlockDocument): string => textAt(texts.valuesOf(node), 'metadata', 'name').trim()

export const isHidden = (node: DocumentNode, texts: BlockDocument): boolean => {
  const said = valueAt(texts.valuesOf(node), ['metadata', 'blockVisibility'])
  return said === false || Object.values(valueAt(texts.valuesOf(node), ['metadata', 'blockVisibility', 'viewport']) ?? {}).includes(false)
}

/** What people call the block that a node stands for. */
export function titleOf(node: DocumentNode, texts: BlockDocument, words: BlockEditorTexts): string {
  const known = texts.of(node)
  if (known) return choiceOf(known, texts.valuesOf(node)).title
  const { name } = closedBlock(node)
  if (name === SYNCED) return words.syncedPattern
  return name === null ? words.looseHtml : texts.find(name)?.choices[0].title ?? name.replace(/^core\//, '')
}

export const titleOfAll = (nodes: readonly DocumentNode[], texts: BlockDocument, words: BlockEditorTexts): string =>
  nodes.length === 1 ? titleOf(nodes[0]!, texts, words) : words.severalBlocks(nodes.length)
